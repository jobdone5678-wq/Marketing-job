/** Light-DOM results stay first so existing form indices survive the introduction of a web component. */
export function* formRoots(root: Document | ShadowRoot | Element): Generator<Document | ShadowRoot | Element> {
  yield root;
  for (const host of root.querySelectorAll('*')) {
    if (host.shadowRoot && !host.closest('[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"]')) {
      yield* formRoots(host.shadowRoot);
    }
  }
}

export function queryFormDom<T extends Element>(root: Document | ShadowRoot | Element, selector: string): T[] {
  return Array.from(formRoots(root)).flatMap((scope) => Array.from(scope.querySelectorAll<T>(selector)));
}

export const pageForms = (doc: Document) => queryFormDom<HTMLFormElement>(doc, 'form');

export function idRoot(el: Element): Document | ShadowRoot {
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root : el.ownerDocument;
}
