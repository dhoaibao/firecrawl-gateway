import { createElement, lazy, useState, type ComponentType } from "react";

type PageModule = { default: ComponentType };

/**
 * A `lazy()` page that can be fetched before it is needed. `lazy()` alone suspends on first render
 * even for a module the browser already has, so a fetched page is rendered directly instead: no
 * fallback flashes, and React does not hold the content back behind it.
 */
export function lazyPage(load: () => Promise<PageModule>) {
  let loaded: ComponentType | undefined;
  let pending: Promise<PageModule> | undefined;

  const fetchModule = () =>
    (pending ??= load().then(
      (module) => {
        loaded = module.default;
        return module;
      },
      (error: unknown) => {
        pending = undefined;
        throw error;
      },
    ));
  const Lazy = lazy(fetchModule);

  function Page() {
    // Chosen once per mount: swapping the component type later would remount the page.
    const [Component] = useState<ComponentType>(() => loaded ?? Lazy);
    return createElement(Component);
  }

  return Object.assign(Page, { preload: async () => void (await fetchModule()) });
}
