// Dashledge's windows are an app, not a browser. A right-click or a long press shows no
// browser menu: WebView2's has Back, Refresh, Save as, Print and More tools, WebKit's has
// Reload. A text field and selected text keep theirs, for copy and paste.
(() => {
  const textInput = /^(text|search|url|email|tel|password|number)$/;
  const keepsMenu = target => {
    if (!target || typeof target.closest !== 'function') return false;
    if (target.closest('textarea, [contenteditable=""], [contenteditable="true"]')) return true;
    const input = target.closest('input');
    return !!input && textInput.test(input.type || 'text');
  };
  window.addEventListener('contextmenu', event => {
    if (keepsMenu(event.target) || String(window.getSelection?.() || '').trim()) return;
    event.preventDefault();
  });
})();
