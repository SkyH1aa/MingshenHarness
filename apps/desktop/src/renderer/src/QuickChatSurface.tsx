import { DialogProvider } from "./components/DialogProvider";
import { ModelCatalogProvider } from "./components/ModelCatalogPreferences";
import { UiPreferencesProvider } from "./components/UiPreferences";
import { QuickChatApp } from "./QuickChatApp";
import "./SurfaceStyles";

export function QuickChatSurface() {
  return (
    <DialogProvider>
      <UiPreferencesProvider>
        <ModelCatalogProvider>
          <QuickChatApp />
        </ModelCatalogProvider>
      </UiPreferencesProvider>
    </DialogProvider>
  );
}
