#!/usr/bin/env python3
"""Kvish local static server - Python 3.8+, standard library only (no pip, no npm).

  python3 scripts/serve.py                  serves production/ if it exists (else the project folder), HTTP :8080 + HTTPS :8443
  python3 scripts/serve.py production       serve a specific folder
  python3 scripts/serve.py . --http-only    the editable index.html (compiled in the browser: slow start, needs internet for the CDNs)

  --port 8080         HTTP port        --https-port 8443   HTTPS port
  --host 0.0.0.0      whole network (default) | 127.0.0.1 = this PC only
  --http-only | --https-only            --verbose            --open (open the browser)

Why both HTTP and HTTPS at once: plain HTTP always works (no certificate prompt) and http://localhost counts as a "secure context", so
everything works on this PC. Another PC on the network needs HTTPS (self-signed certificate, the browser warns once) for the
clipboard buttons; if the certificate gives you trouble, the HTTP address still loads the app.

Things this server does on purpose, because they are classic reasons for "it works on Netlify but not locally":
  * the TLS handshake happens in the connection's own thread, never in the accept loop (browsers open idle speculative connections;
    a server that handshakes while accepting freezes on the first one)
  * no reverse-DNS lookup at start (HTTPServer.server_bind() calls getfqdn(), which can hang for seconds on a misconfigured resolver)
  * IPv4 and IPv6 together, so "localhost" works whichever address the browser tries first
  * correct MIME types whatever /etc/mime.types says (fonts, .mjs, .wasm, .webmanifest), hashed assets cached as immutable like Netlify
  * a start-up check that every file index.html points to exists, and a self-test request before it says "ready"
"""
import argparse, gzip, http.client, os, re, secrets, shutil, socket, socketserver, ssl, subprocess, sys, tempfile, threading, time, webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from email.utils import formatdate
from urllib.parse import unquote, urlsplit

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(HERE)

MIME = {
    '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
    '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm',
    '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
    '.kvish': 'application/zip', '.zip': 'application/zip',
}
COMPRESSIBLE = re.compile(r'\.(html?|m?js|css|json|svg|txt|map|webmanifest|ttf|otf|wasm)$', re.I)
# never expose project internals when the project folder itself is served
DENY = re.compile(r'^(\.|node_modules$|scripts$|loader$|production$|package(-lock)?\.json$|netlify\.toml$|AGENTS\.md$|README\.md$|CONTINUE\.md$|DONE\.txt$)', re.I)
VIRTUAL_IF = re.compile(r'^(lo|docker\d*|br-|virbr|veth|podman|cni|flannel|cali|tun|tap|vmnet|vboxnet|zt|tailscale|wg)', re.I)

QUIET_ERRORS = (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, ssl.SSLError, socket.timeout)


# ----------------------------------------------------------------------------------------------------------------- network helpers
def lan_ips():
    """IPv4 addresses of this PC that another PC can reach, the one on the default route first, virtual bridges (docker, libvirt, ...) last."""
    found, virtual = [], []
    try:   # the address the OS would use to reach the outside world (no packet is sent)
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.connect(('192.0.2.1', 9)); found.append(s.getsockname()[0]); s.close()
    except OSError:
        pass
    try:
        out = subprocess.run(['ip', '-o', '-4', 'addr', 'show'], capture_output=True, text=True, timeout=3).stdout
        for m in re.finditer(r'^\d+:\s+(\S+)\s+inet\s+(\d+\.\d+\.\d+\.\d+)', out, re.M):
            (virtual if VIRTUAL_IF.match(m.group(1)) else found).append(m.group(2))
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        for ai in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            found.append(ai[4][0])
    except OSError:
        pass
    seen, res = set(), []
    for ip in found + virtual:
        if ip.startswith(('127.', '169.254.', '0.')) or ip in seen:
            continue
        seen.add(ip); res.append(ip)
    return res


def ipv6_available():
    try:
        s = socket.socket(socket.AF_INET6, socket.SOCK_STREAM); s.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0); s.close(); return True
    except (OSError, AttributeError):
        return False


def port_is_free(host, port):
    for fam, addr in ((socket.AF_INET, host if host not in ('', '::') else '0.0.0.0'),):
        s = socket.socket(fam, socket.SOCK_STREAM)
        try:
            s.bind((addr, port)); return True
        except OSError:
            return False
        finally:
            s.close()


# --------------------------------------------------------------------------------------------------------------------- certificate
def ensure_cert(ips):
    """Self-signed certificate valid for localhost, this host's names and every LAN IP. Needs the openssl command line tool."""
    openssl = shutil.which('openssl')
    if not openssl:
        raise RuntimeError('openssl not found (Fedora: sudo dnf install openssl)')
    host = socket.gethostname().split('.')[0] or 'localhost'
    names = ['localhost', host, host + '.local']
    san = ','.join(['DNS:' + n for n in dict.fromkeys(names)] + ['IP:127.0.0.1', 'IP:::1'] + ['IP:' + i for i in ips])
    for base in (os.path.join(PROJECT, '.certs', 'python'), os.path.join(tempfile.gettempdir(), 'kvish-certs-%s' % (os.getuid() if hasattr(os, 'getuid') else 'u'))):
        try:
            os.makedirs(base, exist_ok=True)
            key, crt, sanf = (os.path.join(base, n) for n in ('key.pem', 'cert.pem', 'san.txt'))
            have = os.path.exists(key) and os.path.exists(crt) and os.path.exists(sanf) and open(sanf).read() == san
            if have:   # expiring within a week -> make a new one
                chk = subprocess.run([openssl, 'x509', '-checkend', str(7 * 86400), '-noout', '-in', crt], capture_output=True)
                have = chk.returncode == 0
            if not have:
                cfg = os.path.join(base, 'openssl.cnf')
                with open(cfg, 'w') as f:
                    f.write('[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=Kvish local server\nO=Kvish\n'
                            '[v3]\nsubjectAltName=%s\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n' % san)
                r = subprocess.run([openssl, 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', crt, '-days', '825', '-sha256',
                                    '-config', cfg, '-set_serial', '0x' + secrets.token_hex(8)], capture_output=True, text=True)
                if r.returncode != 0:
                    raise RuntimeError('openssl failed: ' + (r.stderr or r.stdout).strip()[-300:])
                with open(sanf, 'w') as f:
                    f.write(san)
            return key, crt
        except OSError:
            continue
    raise RuntimeError('cannot write a certificate anywhere (project .certs/ and the temp folder both failed)')


# ------------------------------------------------------------------------------------------------------------------------ server
class Server(socketserver.ThreadingMixIn, HTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 128

    def __init__(self, host, port, handler, root, tls=None, verbose=False, gzip_on=True):
        self.root, self.tls, self.verbose, self.gzip_on = root, tls, verbose, gzip_on
        self.is_production = os.path.exists(os.path.join(root, '_headers'))
        self.cache = {}
        self.cache_lock = threading.Lock()
        v6 = host in ('0.0.0.0', '', '::') and ipv6_available()
        self.address_family = socket.AF_INET6 if v6 else socket.AF_INET
        super().__init__(('::' if v6 else (host or '0.0.0.0'), port), handler)

    def server_bind(self):
        if self.address_family == socket.AF_INET6:
            try:
                self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)   # dual stack
            except (OSError, AttributeError):
                pass
        if self.allow_reuse_address:
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        socketserver.TCPServer.server_bind(self)      # NOT HTTPServer.server_bind: that one calls getfqdn() = a DNS lookup that can hang
        host, port = self.server_address[:2]
        self.server_name, self.server_port = host, port

    def process_request_thread(self, request, client_address):
        try:
            if self.tls is not None:        # handshake here, in the connection's own thread, with a timeout
                request.settimeout(15)
                request = self.tls.wrap_socket(request, server_side=True)
                request.settimeout(None)
            self.finish_request(request, client_address)
        except QUIET_ERRORS:
            pass                              # a browser that rejects the self-signed certificate, an idle preconnect that closed, ...
        except Exception:
            self.handle_error(request, client_address)
        finally:
            self.shutdown_request(request)

    def handle_error(self, request, client_address):
        if self.verbose:
            import traceback; traceback.print_exc()

    def get_compressed(self, path, st, data):
        key = (path, st.st_mtime_ns, st.st_size)
        with self.cache_lock:
            hit = self.cache.get(key)
        if hit is None:
            hit = gzip.compress(data, 6)
            with self.cache_lock:
                self.cache = {k: v for k, v in self.cache.items() if k[0] != path}
                self.cache[key] = hit
        return hit


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'KvishServe/1.0'
    timeout = 60

    def log_message(self, fmt, *args):
        pass

    def address_string(self):
        return self.client_address[0]

    def _resolve(self):
        raw = urlsplit(self.path).path
        try:
            p = unquote(raw, errors='strict')
        except UnicodeDecodeError:
            return None
        if '\0' in p:
            return None
        parts = [s for s in p.split('/') if s]
        # the one thing reachable in production/ while developing: the source archive the app links to
        source_zip = len(parts) == 2 and parts[0] == 'production' and re.fullmatch(r'kvish-[\w.+-]+\.zip', parts[1])
        if not source_zip and any(s == '..' or DENY.match(s) for s in parts):
            return None
        root = self.server.root
        f = os.path.realpath(os.path.join(root, *parts))
        if f != root and not f.startswith(root + os.sep):
            return None
        if os.path.isdir(f):
            f = os.path.join(f, 'index.html')
        return f if os.path.isfile(f) else None

    def _send(self, code, headers, body=b'', head=False, note=''):
        self.send_response(code)
        for k, v in headers.items():
            self.send_header(k, str(v))
        if 'Content-Length' not in headers:
            self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if not head and body:
            self.wfile.write(body)
        if self.server.verbose or code >= 400:      # misses are always shown: a 404 for an asset is the usual reason for a half-loaded page
            print('  %s %s %s %s' % (code, self.command, self.path, note), flush=True)

    def _serve(self, head):
        try:
            self._serve_inner(head)
        except QUIET_ERRORS:
            self.close_connection = True

    def _dir_listing(self):
        # a folder without an index page is listed (the app reads the plugins folder this way in development)
        raw = urlsplit(self.path).path
        try:
            p = unquote(raw, errors='strict')
        except UnicodeDecodeError:
            return None
        if '\0' in p:
            return None
        parts = [s for s in p.split('/') if s]
        if any(s == '..' or DENY.match(s) for s in parts):
            return None
        root = self.server.root
        d = os.path.realpath(os.path.join(root, *parts))
        if (d != root and not d.startswith(root + os.sep)) or not os.path.isdir(d) or os.path.isfile(os.path.join(d, 'index.html')):
            return None
        return d

    def _serve_inner(self, head):
        d = self._dir_listing()
        if d is not None:
            from html import escape as _esc
            from urllib.parse import quote as _quote
            names = sorted(n for n in os.listdir(d) if not DENY.match(n))
            rel = '/' + os.path.relpath(d, self.server.root).replace(os.sep, '/')
            items = ''.join('<li><a href="%s%s">%s</a></li>' % (_quote(n), '/' if os.path.isdir(os.path.join(d, n)) else '', _esc(n)) for n in names)
            body = ('<!doctype html><html><head><meta charset="utf-8"><title>Index of %s</title></head><body><h1>Index of %s</h1><ul>%s</ul></body></html>' % (_esc(rel), _esc(rel), items)).encode('utf-8')
            return self._send(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff'}, body, head)
        f = self._resolve()
        if f is None:
            return self._send(404, {'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff'}, b'Not found', head)
        st = os.stat(f)
        ext = os.path.splitext(f)[1].lower()
        rel = '/' + os.path.relpath(f, self.server.root).replace(os.sep, '/')
        etag = 'W/"%x-%x"' % (st.st_size, int(st.st_mtime * 1000))
        hdr = {
            'Content-Type': MIME.get(ext, 'application/octet-stream'), 'ETag': etag, 'Last-Modified': formatdate(st.st_mtime, usegmt=True),
            'Vary': 'Accept-Encoding', 'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'public, max-age=31536000, immutable' if (self.server.is_production and rel.startswith('/assets/')) else 'no-cache',
        }
        inm = self.headers.get('If-None-Match')
        if inm and (inm.strip() == '*' or etag in [x.strip() for x in inm.split(',')]):
            return self._send(304, dict(hdr, **{'Content-Length': 0}), b'', True, 'not modified')
        use_gz = (self.server.gzip_on and COMPRESSIBLE.search(f) and st.st_size > 1024 and 'gzip' in (self.headers.get('Accept-Encoding') or '').lower())
        if use_gz and not head:
            with open(f, 'rb') as fh:
                data = fh.read()
            body = self.server.get_compressed(f, st, data)
            hdr.update({'Content-Encoding': 'gzip', 'Content-Length': len(body)})
            return self._send(200, hdr, body, False, 'gzip')
        if use_gz:
            hdr['Content-Encoding'] = 'gzip'
            with open(f, 'rb') as fh:
                hdr['Content-Length'] = len(self.server.get_compressed(f, st, fh.read()))
            return self._send(200, hdr, b'', True)
        hdr['Content-Length'] = st.st_size
        self.send_response(200)
        for k, v in hdr.items():
            self.send_header(k, str(v))
        self.end_headers()
        if not head:
            with open(f, 'rb') as fh:
                shutil.copyfileobj(fh, self.wfile, 256 * 1024)
        if self.server.verbose:
            print('  200 %s %s' % (self.command, self.path), flush=True)

    def do_GET(self):
        self._serve(False)

    def do_HEAD(self):
        self._serve(True)

    def _no(self):
        self._send(405, {'Allow': 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8'}, b'Method not allowed')

    do_POST = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = _no


# ---------------------------------------------------------------------------------------------------------------------------- checks
def check_build(root):
    """Every local file that index.html refers to must exist; otherwise the page would half-load, which looks like 'the app does not work'."""
    problems = []
    try:
        html = open(os.path.join(root, 'index.html'), encoding='utf8', errors='replace').read()
    except OSError as e:
        return ['cannot read index.html: %s' % e]
    tags = re.findall(r'<(?:script|link|img|source|video|audio|iframe|embed)\b[^>]*>', html, re.I)   # real tags only, not strings inside inline scripts
    urls = [m.group(1) for t in tags for m in re.finditer(r'''\b(?:src|href)\s*=\s*["']([^"'#?]+)''', t, re.I)]
    for u in urls:
        if re.match(r'^(https?:|//|data:|mailto:|blob:|javascript:)', u):
            continue
        p = os.path.normpath(os.path.join(root, u.lstrip('/')))
        if not os.path.exists(p):
            problems.append(u)
    return sorted(set(problems))


def self_test(port, tls):
    try:
        if tls:
            ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
            c = http.client.HTTPSConnection('127.0.0.1', port, timeout=8, context=ctx)
        else:
            c = http.client.HTTPConnection('127.0.0.1', port, timeout=8)
        c.request('GET', '/', headers={'Accept-Encoding': 'gzip'}); r = c.getresponse(); data = r.read(); c.close()
        return r.status == 200 and len(data) > 100, 'HTTP %d, %d bytes' % (r.status, len(data))
    except Exception as e:    # noqa
        return False, str(e)


def firewall_hint(ports):
    fw = shutil.which('firewall-cmd')
    if not fw or sys.platform != 'linux':
        return
    try:
        if subprocess.run([fw, '--state'], capture_output=True, text=True, timeout=4).stdout.strip() != 'running':
            return
        closed = [p for p in ports if subprocess.run([fw, '--query-port=%d/tcp' % p], capture_output=True, timeout=4).returncode != 0]
    except (OSError, subprocess.SubprocessError):
        return
    if closed:
        add = ' '.join('--add-port=%d/tcp' % p for p in closed)
        print('\n  The firewall (firewalld) is running and port%s %s %s not open. This PC works; OTHER PCs will not connect until you run:'
              % ('s' if len(closed) > 1 else '', ', '.join(map(str, closed)), 'are' if len(closed) > 1 else 'is'))
        print('      sudo firewall-cmd %s                                    (until the next reload / reboot)' % add)
        print('      sudo firewall-cmd --permanent %s && sudo firewall-cmd --reload   (permanent)' % add)


def main():
    ap = argparse.ArgumentParser(description='Kvish local static server (HTTP + HTTPS, standard library only).')
    ap.add_argument('dir', nargs='?', help='folder to serve (default: production/ if built, else the project folder)')
    ap.add_argument('--port', type=int, default=None, help='HTTP port (default 8080)')
    ap.add_argument('--https-port', type=int, default=None, help='HTTPS port (default 8443)')
    ap.add_argument('--host', default=os.environ.get('HOST', '0.0.0.0'), help='0.0.0.0 = whole network (default), 127.0.0.1 = this PC only')
    ap.add_argument('--http-only', action='store_true'); ap.add_argument('--https-only', action='store_true')
    ap.add_argument('--no-gzip', action='store_true'); ap.add_argument('--verbose', action='store_true'); ap.add_argument('--open', action='store_true')
    a = ap.parse_args()

    if a.dir:
        root = os.path.realpath(os.path.join(os.getcwd(), a.dir))
    else:
        prod = os.path.join(PROJECT, 'production')
        root = os.path.realpath(prod if os.path.exists(os.path.join(prod, 'index.html')) else PROJECT)
    if not os.path.exists(os.path.join(root, 'index.html')):
        print('No index.html in %s%s' % (root, '\n  Build first:  node scripts/build.mjs   (or: npm run build)' if os.path.basename(root) == 'production' else ''), file=sys.stderr)
        return 1
    is_prod = os.path.exists(os.path.join(root, '_headers'))

    want_http, want_https = not a.https_only, not a.http_only
    ips = lan_ips()
    tls = None
    cert_note = ''
    if want_https:
        try:
            key, crt = ensure_cert(ips)
            tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); tls.load_cert_chain(crt, key)
            tls.minimum_version = ssl.TLSVersion.TLSv1_2
        except Exception as e:  # noqa
            cert_note = 'HTTPS is off: %s' % e
            want_https = False
            if not want_http:
                print(cert_note, file=sys.stderr); return 1

    servers = []   # (proto, server)
    def start(proto, port, explicit, tls_ctx):
        p = port
        if not explicit:
            while p < port + 30 and not port_is_free(a.host, p):
                p += 1
        try:
            srv = Server(a.host, p, Handler, root, tls=tls_ctx, verbose=a.verbose, gzip_on=not a.no_gzip)
        except OSError as e:
            if e.errno in (98, 48, 10048):
                print('Port %d is already in use. Pick another:  python3 scripts/serve.py --%sport %d' % (p, 'https-' if tls_ctx else '', p + 1), file=sys.stderr)
            elif e.errno in (13, 10013):
                print('No permission for port %d (ports below 1024 need root). Use e.g. 8080.' % p, file=sys.stderr)
            else:
                print('Cannot listen on port %d: %s' % (p, e), file=sys.stderr)
            return None
        threading.Thread(target=srv.serve_forever, kwargs={'poll_interval': 0.25}, daemon=True).start()
        servers.append((proto, srv)); return srv

    if want_http and start('http', a.port or 8080, a.port is not None, None) is None:
        return 1
    if want_https and start('https', a.https_port or 8443, a.https_port is not None, tls) is None:
        return 1

    print('\n  Kvish %s - serving %s\n' % ('PRODUCTION build' if is_prod else 'SOURCE index.html (compiled in the browser: slow to start, needs internet for the CDNs)',
                                         os.path.relpath(root, os.getcwd()) or '.'))
    ok_all = True
    for proto, srv in servers:
        port = srv.server_address[1]
        okk, info = self_test(port, proto == 'https'); ok_all &= okk
        print('  %-5s  This PC:   %s://localhost:%d/      self-test: %s (%s)' % (proto.upper(), proto, port, 'OK' if okk else 'FAILED', info))
        if a.host in ('0.0.0.0', '', '::'):
            for ip in ips:
                print('         Network:   %s://%s:%d/' % (proto, ip, port))
    if a.host not in ('0.0.0.0', '', '::'):
        print('\n  (bound to %s only; use --host 0.0.0.0 to share it on the network)' % a.host)
    elif not ips:
        print('\n  No network address found (not connected?). Only this PC can reach it.')
    if cert_note:
        print('\n  ' + cert_note + ' - the HTTP address still works.')
    if any(p == 'https' for p, _ in servers):
        print('\n  HTTPS uses a self-signed certificate: the browser warns once ("Advanced" -> continue). It is only needed on OTHER PCs, for the clipboard buttons.')
    if any(p == 'http' for p, _ in servers) and a.host in ('0.0.0.0', '', '::') and ips:
        print('  Plain HTTP works everywhere, but on other PCs the clipboard buttons are disabled by the browser.')
    if is_prod:
        missing = check_build(root)
        if missing:
            print('\n  WARNING: index.html refers to files that are missing from the build: %s\n  The page will load only partly. Rebuild:  node scripts/build.mjs' % ', '.join(missing[:8]))
    if a.host in ('0.0.0.0', '', '::'):
        firewall_hint([s.server_address[1] for _, s in servers])
    print('\n  Ctrl+C to stop.\n', flush=True)
    if a.open and servers:
        webbrowser.open('%s://localhost:%d/' % (servers[0][0], servers[0][1].server_address[1]))
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        print('\n  stopped.')
    for _, srv in servers:
        srv.shutdown(); srv.server_close()
    return 0 if ok_all else 2


if __name__ == '__main__':
    sys.exit(main())
