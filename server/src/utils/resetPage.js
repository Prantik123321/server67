'use strict';

/** Minimal hosted page that completes password reset / shows email-verified status. The token never leaves the URL fragment until submitted. */
function renderResetPage(nonce) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>NodeShare</title>
<style nonce="${nonce}">body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0e1016;color:#e8eaf2;font:15px system-ui,sans-serif}
main{width:360px;max-width:92vw;background:#151823;border:1px solid #2a3042;border-radius:16px;padding:28px}h1{margin:0 0 6px;font-size:22px}p{color:#8b93a8}
input,button{width:100%;box-sizing:border-box;padding:10px 12px;margin-top:10px;border-radius:9px;border:1px solid #2a3042;background:#1b1f2d;color:inherit;font:inherit}
button{background:linear-gradient(135deg,#7c5cff,#5b8cff);border:0;cursor:pointer}.ok{color:#3ddc97}.bad{color:#ff8b97}[hidden]{display:none}</style></head>
<body><main><h1>NodeShare</h1><p id="msg">Checking your link…</p>
<form id="f" hidden><input id="p1" type="password" minlength="8" maxlength="72" placeholder="New password" autocomplete="new-password" required>
<input id="p2" type="password" placeholder="Repeat new password" autocomplete="new-password" required><button type="submit">Set new password</button></form></main>
<script nonce="${nonce}">
(function(){
  var q=new URLSearchParams(location.hash.slice(1));var token=q.get('access_token'),type=q.get('type'),err=q.get('error_description');
  history.replaceState(null,'',location.pathname);
  var msg=document.getElementById('msg'),f=document.getElementById('f');
  function say(t,c){msg.textContent=t;msg.className=c||''}
  if(err){say(err.replace(/\\+/g,' '),'bad');return}
  if(type==='recovery'&&token){say('Choose a new password for your account.');f.hidden=false}
  else if(token||type==='signup'||type==='email'){say('Your email address is verified. Return to the NodeShare app and sign in.','ok')}
  else{say('This link is invalid or has expired. Request a new one from the app.','bad')}
  f.addEventListener('submit',function(e){e.preventDefault();
    var a=document.getElementById('p1').value,b=document.getElementById('p2').value;
    if(a!==b){say('Passwords do not match.','bad');return}
    fetch('/v1/auth/password-update',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({accessToken:token,password:a})})
      .then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})})
      .then(function(r){if(r.ok){f.hidden=true;say('Password updated. You can now sign in to NodeShare.','ok')}else say((r.j.error&&r.j.error.message)||'Could not update the password.','bad')})
      .catch(function(){say('Cannot reach the server. Try again.','bad')});
  });
})();
</script></body></html>`;
}

module.exports = { renderResetPage };
