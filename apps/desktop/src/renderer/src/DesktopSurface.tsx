import { lazy, Suspense } from "react";
import { DesktopShell } from "./components/DesktopShell";
import { DialogProvider } from "./components/DialogProvider";
import { ModelCatalogProvider } from "./components/ModelCatalogPreferences";
import { UiPreferencesProvider } from "./components/UiPreferences";
import "./SurfaceStyles";

const App = lazy(async () => {
  const module = await import("./App");
  return { default: module.App };
});

export function DesktopSurface() {
  return (
    <DialogProvider>
      <DesktopShell>
        <UiPreferencesProvider>
          <ModelCatalogProvider>
            <Suspense
              fallback={
                <main className="boot-shell" role="status" aria-live="polite">
                  <div className="boot-mark" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </div>
                  <div className="boot-title">Mingshen Harness</div>
                  <div className="boot-status">正在加载工作区</div>
                </main>
              }
            >
              <App />
            </Suspense>
          </ModelCatalogProvider>
        </UiPreferencesProvider>
      </DesktopShell>
    </DialogProvider>
  );
}
