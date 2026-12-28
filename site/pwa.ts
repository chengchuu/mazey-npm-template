export interface SitePwaConfig {
  appName: string;
  enabled: boolean;
  scope: string;
  serviceWorkerUrl: string;
}

interface InstallChoice {
  outcome: "accepted" | "dismissed";
  platform?: string;
}

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<InstallChoice>;
}

interface NavigatorWithStandalone extends Navigator {
  standalone?: boolean;
}

interface WindowWithIdleCallback {
  requestIdleCallback?: (callback: () => void) => number;
}

function listenForMediaChanges(
  media: MediaQueryList,
  listener: () => void,
): () => void {
  if (media.addEventListener) {
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }
  media.addListener(listener);
  return () => media.removeListener(listener);
}

function setHidden(elements: Element[], hidden: boolean): void {
  elements.forEach((element) => {
    if (element instanceof HTMLElement) element.hidden = hidden;
  });
}

function statusAnnouncer(documentRef: Document): (message: string) => void {
  const regions = Array.from(
    documentRef.querySelectorAll<HTMLElement>("[data-pwa-status]"),
  );
  return (message) =>
    regions.forEach((region) => (region.textContent = message));
}

function standaloneMedia(windowRef: Window): MediaQueryList | null {
  try {
    return windowRef.matchMedia("(display-mode: standalone)");
  } catch {
    return null;
  }
}

export function shouldRegisterSiteServiceWorker(
  config: SitePwaConfig,
  locationRef: Location,
  navigatorRef: Navigator,
): boolean {
  try {
    const isLocalhost = new Set(["localhost", "127.0.0.1", "[::1]"]).has(
      locationRef.hostname,
    );
    return (
      config.enabled &&
      typeof navigatorRef.serviceWorker?.register === "function" &&
      (locationRef.protocol === "https:" || isLocalhost) &&
      locationRef.pathname.startsWith(config.scope)
    );
  } catch {
    return false;
  }
}

export function initializeInstallExperience(
  documentRef: Document,
  windowRef: Window,
  navigatorRef: NavigatorWithStandalone,
  appName: string,
): () => void {
  const installButtons = Array.from(
    documentRef.querySelectorAll<HTMLButtonElement>("[data-pwa-install]"),
  );
  const installHelp = Array.from(
    documentRef.querySelectorAll<HTMLElement>("[data-pwa-install-help]"),
  );
  const announce = statusAnnouncer(documentRef);
  const displayMode = standaloneMedia(windowRef);
  const isStandalone = () =>
    displayMode?.matches || navigatorRef.standalone === true;
  let deferredPrompt: BeforeInstallPromptEvent | null = null;

  const setInstallButtonsHidden = (hidden: boolean) => {
    installButtons.forEach((button) => {
      button.hidden = hidden;
      const container = button.closest<HTMLElement>(
        "[data-pwa-install-container]",
      );
      if (container) container.hidden = hidden;
    });
  };

  const showInstalledState = () => {
    deferredPrompt = null;
    setInstallButtonsHidden(true);
    setHidden(installHelp, true);
  };

  const handlePromptAvailable = (event: Event) => {
    if (!installButtons.length || isStandalone()) return;
    const promptEvent = event as BeforeInstallPromptEvent;
    promptEvent.preventDefault();
    deferredPrompt = promptEvent;
    announce("");
    setHidden(installHelp, false);
    installButtons.forEach((button) => {
      button.disabled = false;
    });
    setInstallButtonsHidden(false);
  };

  const handleInstall = async () => {
    if (!deferredPrompt) return;
    const promptEvent = deferredPrompt;
    installButtons.forEach((button) => (button.disabled = true));

    let message: string;
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      message =
        choice.outcome === "accepted"
          ? "The app installation was accepted."
          : "Installation was dismissed. You can still use your browser's install menu later.";
    } catch {
      message =
        "The browser could not open its installation prompt. Use the browser's install menu instead.";
    }
    // Installation or a newer prompt may have superseded this choice.
    if (deferredPrompt !== promptEvent) return;
    deferredPrompt = null;
    setInstallButtonsHidden(true);
    announce(message);
  };

  const handleInstalled = () => {
    showInstalledState();
    announce(`${appName} was installed.`);
  };
  const handleDisplayMode = () => {
    if (isStandalone()) showInstalledState();
  };

  handleDisplayMode();
  installButtons.forEach((button) =>
    button.addEventListener("click", handleInstall),
  );
  windowRef.addEventListener("beforeinstallprompt", handlePromptAvailable);
  windowRef.addEventListener("appinstalled", handleInstalled);
  const removeDisplayModeListener = displayMode
    ? listenForMediaChanges(displayMode, handleDisplayMode)
    : null;

  return () => {
    deferredPrompt = null;
    installButtons.forEach((button) =>
      button.removeEventListener("click", handleInstall),
    );
    windowRef.removeEventListener("beforeinstallprompt", handlePromptAvailable);
    windowRef.removeEventListener("appinstalled", handleInstalled);
    removeDisplayModeListener?.();
  };
}

export async function registerSiteServiceWorker(
  config: SitePwaConfig,
  windowRef: Window,
  navigatorRef: Navigator,
): Promise<ServiceWorkerRegistration | null> {
  if (
    !shouldRegisterSiteServiceWorker(config, windowRef.location, navigatorRef)
  ) {
    return null;
  }

  try {
    return await navigatorRef.serviceWorker.register(config.serviceWorkerUrl, {
      scope: config.scope,
    });
  } catch (error) {
    console.error(
      `Failed to register the ${config.appName} service worker.`,
      error,
    );
    return null;
  }
}

export function initializeSitePwa(config: SitePwaConfig): void {
  if (
    typeof document === "undefined" ||
    typeof window === "undefined" ||
    typeof navigator === "undefined"
  ) {
    return;
  }
  const root = document.documentElement;
  if (root.dataset.pwaReady === "true") return;
  root.dataset.pwaReady = "true";

  initializeInstallExperience(document, window, navigator, config.appName);
  if (!shouldRegisterSiteServiceWorker(config, window.location, navigator))
    return;

  const scheduleRegistration = () => {
    const idleWindow = window as unknown as WindowWithIdleCallback;
    if (idleWindow.requestIdleCallback) {
      idleWindow.requestIdleCallback(() => {
        void registerSiteServiceWorker(config, window, navigator);
      });
    } else {
      window.setTimeout(() => {
        void registerSiteServiceWorker(config, window, navigator);
      }, 0);
    }
  };

  if (document.readyState === "complete") scheduleRegistration();
  else window.addEventListener("load", scheduleRegistration, { once: true });
}
