(function(){var D=window.KV_LD_I18N,c=new URL(location.href).searchParams.get('lang'),s=(Object.prototype.hasOwnProperty.call(D,c)?D[c]:D.en).split('|'),L=document.getElementById('kv-ld');
L.dir=s[9]||'ltr';if(D[c])L.lang=c;
if(s[8]){var n=L.querySelector('.kv-ld-name');n.textContent=s[8];n.hidden=false;L.querySelector('.kv-ld-wm').style.display='none'}
document.getElementById('kv-ld-label').textContent=s[0];document.getElementById('kv-ld-sub').textContent=s[1];
/* the card with the app name is shown right now, in the right language. The logo joins it when its file has arrived (logo.js). */
L.classList.add('on');try{performance.mark('kv:card')}catch(e){}})();
