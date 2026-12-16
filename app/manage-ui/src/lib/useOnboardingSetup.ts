import { useCallback, useEffect, useRef, useState } from "react";
import {
  getConfig,
  getShoggothProductStatus,
  getShoggothProviders,
  getStatus,
  updateConfig,
} from "../api/client";
import type {
  BackendStatus,
  ShoggothProductStatus,
  ShoggothProviderSnapshot,
} from "../types";
import { telemetryOnboardingStep } from "./productTelemetry";

export const SETUP_SEEN_KEY = "shoggoth.setup.seen";
const DRAWER_PROVIDER_POLL_MS = 2500;
const STARTING_RECHECK_MS = 2000;

export function writeSetupSeen() {
  try {
    window.localStorage.setItem(SETUP_SEEN_KEY, "1");
  } catch {
    /* localStorage may be unavailable */
  }
}

function isPreloadSetupCompleted(): boolean {
  try {
    // A changed loopback port or cleared web storage loses the local flag.
    // The preload still knows whether this installation completed onboarding.
    const host = (window as Window & { openclawDesktop?: { getConfig?: () => { setupCompleted?: boolean } } }).openclawDesktop;
    return host?.getConfig?.()?.setupCompleted === true;
  } catch {
    return false;
  }
}

export function isAssistantOrProviderReady(
  providers: ShoggothProviderSnapshot | null,
  statuses: BackendStatus[] | null,
): boolean {
  const shoggothReady = providers?.profile?.ready === true;
  const localAssistantReady = (statuses ?? []).some(
    (backend) => backend.info?.connectionMode !== "builtin-service" && backend.connected === true,
  );
  return shoggothReady || localAssistantReady;
}

export function useOnboardingSetup() {
  const [showBanner, setShowBanner] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [productStatus, setProductStatus] = useState<ShoggothProductStatus | null>(null);
  const [providerSnapshot, setProviderSnapshot] = useState<ShoggothProviderSnapshot | null>(null);
  const completedRef = useRef(false);
  const onboardingEpochRef = useRef<string | null>(null);

  const persistCompletion = useCallback(async () => {
    if (completedRef.current) return;
    completedRef.current = true;
    writeSetupSeen();
    setShowBanner(false);
    setDrawerOpen(false);
    try {
      await updateConfig({ setupCompletedAt: Date.now() });
    } catch {
      /* Keep banner dismissed locally if config persistence fails transiently */
    }
  }, []);

  // Run initial assistant and provider detection asynchronously without blocking shell entry.
  useEffect(() => {
    if (isPreloadSetupCompleted()) {
      completedRef.current = true;
      writeSetupSeen();
      return;
    }
    let alive = true;
    let recheckTimer: number | undefined;

    const runDetection = async (allowRecheck: boolean) => {
      const [statusResult, providersResult, backendsResult] = await Promise.allSettled([
        getShoggothProductStatus(),
        getShoggothProviders(),
        getStatus(),
      ]);
      if (!alive || completedRef.current) return;

      const nextProductStatus = statusResult.status === "fulfilled" ? statusResult.value : null;
      const nextProviders = providersResult.status === "fulfilled" ? providersResult.value : null;
      const nextStatuses = backendsResult.status === "fulfilled" ? backendsResult.value : null;

      if (nextProductStatus) setProductStatus(nextProductStatus);
      if (nextProviders) setProviderSnapshot(nextProviders);

      if (isAssistantOrProviderReady(nextProviders, nextStatuses)) {
        setShowBanner(false);
        return;
      }

      setShowBanner(true);

      const hasStartingLocal = (nextStatuses ?? []).some(
        (backend) => backend.info?.connectionMode !== "builtin-service" && backend.info?.starting === true,
      );
      if (allowRecheck && hasStartingLocal) {
        recheckTimer = window.setTimeout(() => {
          void runDetection(false);
        }, STARTING_RECHECK_MS);
      }
    };

    void getConfig()
      .then((cfg) => {
        if (!alive || completedRef.current) return;
        if (cfg.setupCompletedAt || cfg.token) {
          completedRef.current = true;
          writeSetupSeen();
          setShowBanner(false);
          return;
        }
        return runDetection(true);
      })
      .catch(() => {
        /* If config cannot be read yet, keep workspace clear and non-blocking. */
      });

    return () => {
      alive = false;
      if (recheckTimer !== undefined) window.clearTimeout(recheckTimer);
    };
  }, []);

  const refreshProviders = useCallback(async (): Promise<ShoggothProviderSnapshot | null> => {
    try {
      const next = await getShoggothProviders();
      setProviderSnapshot(next);
      return next;
    } catch {
      return null;
    }
  }, []);

  // While the provider drawer is open, refresh snapshot on focus and light polling so
  // browser-based ChatGPT sign-in updates automatically.
  useEffect(() => {
    if (!drawerOpen || completedRef.current) return;
    let alive = true;
    const sync = async () => {
      const next = await refreshProviders();
      if (!alive || completedRef.current) return;
      if (next?.profile?.ready === true) {
        if (onboardingEpochRef.current) {
          telemetryOnboardingStep("connection_verified", onboardingEpochRef.current);
          onboardingEpochRef.current = null;
        }
        await persistCompletion();
      }
    };
    const onFocus = () => { void sync(); };
    window.addEventListener("focus", onFocus);
    const interval = window.setInterval(() => { void sync(); }, DRAWER_PROVIDER_POLL_MS);
    return () => {
      alive = false;
      window.removeEventListener("focus", onFocus);
      window.clearInterval(interval);
    };
  }, [drawerOpen, persistCompletion, refreshProviders]);

  const openDrawer = useCallback(() => {
    onboardingEpochRef.current = telemetryOnboardingStep("configuration_started");
    setDrawerOpen(true);
    void refreshProviders();
  }, [refreshProviders]);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
  }, []);

  const dismissBanner = useCallback(() => {
    void persistCompletion();
  }, [persistCompletion]);

  const handleBuiltInConfigured = useCallback(async () => {
    const next = await refreshProviders();
    if (next?.profile?.ready === true) {
      if (onboardingEpochRef.current) {
        telemetryOnboardingStep("connection_verified", onboardingEpochRef.current);
        onboardingEpochRef.current = null;
      }
      await persistCompletion();
    }
  }, [persistCompletion, refreshProviders]);

  const handleCustomEndpointConfigured = useCallback(async (): Promise<boolean> => {
    const next = await refreshProviders();
    const ready = next?.profile?.ready === true;
    if (ready) {
      onboardingEpochRef.current = null;
      await persistCompletion();
    }
    return ready;
  }, [persistCompletion, refreshProviders]);

  return {
    showBanner,
    drawerOpen,
    productStatus,
    providerSnapshot,
    openDrawer,
    closeDrawer,
    dismissBanner,
    handleBuiltInConfigured,
    handleCustomEndpointConfigured,
  };
}
