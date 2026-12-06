(() => {
'use strict';

/* ============================================================ 轻提示 */
function showToast(message, isError) {
  const existing = document.querySelector('.toast');
  if (existing && existing.parentNode) existing.parentNode.removeChild(existing);

  const toast = document.createElement('div');
  toast.className = isError ? 'toast error' : 'toast';
  const icon = document.createElement('div');
  icon.className = 'toast-icon';
  icon.textContent = isError ? '\u2715' : '\u2713';
  const msg = document.createElement('div');
  msg.textContent = message;
  toast.appendChild(icon);
  toast.appendChild(msg);
  document.body.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('show'));
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 360);
  }, 1800);
}

/* ============================================================ 复制 */
function copyText(text, label) {
  if (!text) { showToast('没有可复制的内容', true); return; }
  const ok = () => showToast(label + ' 已复制到剪贴板');
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let success = false;
    try { success = document.execCommand('copy'); } catch (e) { success = false; }
    document.body.removeChild(ta);
    if (success) ok(); else showToast('复制失败，请长按链接手动复制', true);
  };
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(ok).catch(fallback);
  } else {
    fallback();
  }
}

function copyKey(key, label) {
  const links = (window.CFIP_HOME && window.CFIP_HOME.links) || {};
  copyText(links[key] || '', label);
}

/* ============================================================ 退出登录 */
function logout() {
  if (confirm('确定要退出登录吗？')) {
    const u = new URL(window.location.href);
    u.searchParams.delete('password');
    window.location.href = u.toString();
  }
}

/* ============================================================ 订阅条目键盘可操作 */
function initLinkItems() {
  const list = document.querySelector('.linklist');
  if (!list) return;
  list.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const item = e.target.closest ? e.target.closest('.link-item') : null;
    if (!item) return;
    e.preventDefault();
    item.click();
  });
}
initLinkItems();

/* 暴露给内联 onclick 使用 */
window.showToast = showToast;
window.copyText = copyText;
window.copyKey = copyKey;
window.logout = logout;
})();
