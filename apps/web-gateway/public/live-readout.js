/** Patch live readouts in place. Action elements need the new snapshot's handlers. */
export function updateReadout(host, ...nodes) {
  nodes.forEach((next, i) => {
    const old = host.childNodes[i];
    if (!old) return void host.append(next);
    if (old === next) return;
    if (next.matches?.(".session-invoice") && old.isEqualNode(next)) return;
    if (old.nodeName !== next.nodeName || next.matches?.(".session-action-errors, .session-invoice, button, input, select, textarea, form, a, [tabindex], [role=button]")) {
      const focused = old === document.activeElement;
      old.replaceWith(next);
      if (focused) next.focus?.({preventScroll:true});
      return;
    }
    if (next.nodeType === Node.TEXT_NODE) {
      if (old.data !== next.data) old.data = next.data;
      return;
    }
    for (const attr of old.getAttributeNames())
      if (!next.hasAttribute(attr)) old.removeAttribute(attr);
    for (const {name,value} of next.attributes)
      if (old.getAttribute(name) !== value) old.setAttribute(name,value);
    updateReadout(old, ...next.childNodes);
  });
  while (host.childNodes.length > nodes.length) host.lastChild.remove();
}
