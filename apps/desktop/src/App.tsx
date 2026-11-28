import { DebugPanel } from "./DebugPanel";
import { OverlaySettingsForm } from "./control/OverlaySettingsForm";
import { SimPlayer } from "./control/SimPlayer";

export function App() {
  return (
    <main className="control">
      <h1>LyricLens</h1>
      <SimPlayer />
      <OverlaySettingsForm />
      <DebugPanel />
    </main>
  );
}
