'use strict';

// Suppress native title bubbles as well as the removed custom hover hints.
// Preserve icon-button names for screen readers before removing their titles.
(() => {
  function removeTitle(element) {
    const title = element.getAttribute('title');
    if (title === null) return;
    if (title && element.matches('button, a, [role="button"]')
      && !element.hasAttribute('aria-label') && !element.hasAttribute('aria-labelledby')
      && !element.textContent.trim()) element.setAttribute('aria-label', title);
    element.removeAttribute('title');
  }
  function stripTree(element) {
    removeTitle(element);
    element.querySelectorAll('[title]').forEach(removeTitle);
  }
  stripTree(document.documentElement);
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') removeTitle(record.target);
      else for (const node of record.addedNodes) if (node.nodeType === 1) stripTree(node);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });
})();
