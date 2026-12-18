'use strict';
const desktop = window.matchMedia('(min-width: 801px) and (pointer: fine)');
for (const project of document.querySelectorAll('section a')) {
  project.addEventListener('click', event => {
    if (!desktop.matches || event.defaultPrevented || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    const width = Math.round(screen.availWidth * 0.92);
    const height = Math.round(screen.availHeight * 0.90);
    const left = Math.round((screen.availLeft || 0) + (screen.availWidth - width) / 2);
    const top = Math.round((screen.availTop || 0) + (screen.availHeight - height) / 2);
    const popup = window.open('about:blank', '_blank', [
      'popup=yes', 'menubar=no', 'toolbar=no', 'resizable=yes', 'scrollbars=yes',
      'width=' + width, 'height=' + height, 'left=' + left, 'top=' + top
    ].join(','));
    if (!popup) return;
    popup.opener = null;
    popup.location.replace(project.href);
    event.preventDefault();
  });
}
