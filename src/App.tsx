/**
 * Alpine Horizon — Root React mount isolating the WebGL canvas container from
 * sibling HUD overlays so UI state changes never recreate the 3D scene.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { ViewportHUD } from './components/ViewportHUD';
import {
  DEFAULT_WORLD_SETTINGS,
  type CameraMode,
  type DebugTelemetry,
  type WorldSettings,
} from './engine/config';
import { WorldEngine } from './engine/WorldEngine';

const INITIAL_TELEMETRY: DebugTelemetry = {
  fps: 60,
  frameMs: 16.6,
  activeChunks: 81,
  queuedChunks: 0,
  drawCalls: 0,
  triangles: 0,
  speedKmh: 0,
  rpm: 1400,
  gear: '1',
  leanDeg: 0,
  pitchDeg: 0,
  elevationM: 6,
  boostPct: 100,
  isBoosting: false,
  isAirborne: false,
  roadSurface: 'asphalt',
  bankDeg: 0,
  playerX: 0,
  playerY: 0,
  playerZ: 0,
  sunElevationDeg: 22,
  autoDrive: false,
  cameraMode: 'chase',
  isSoftwareGl: false,
};

export default function App() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<WorldEngine | null>(null);

  const [settings, setSettings] = useState<WorldSettings>(DEFAULT_WORLD_SETTINGS);
  const [telemetry, setTelemetry] = useState<DebugTelemetry>(INITIAL_TELEMETRY);
  const [hudCollapsed, setHudCollapsed] = useState(false);
  const [contextLost, setContextLost] = useState(false);

  const handleToggleCollapse = useCallback(() => {
    setHudCollapsed((prev) => !prev);
  }, []);

  useEffect(() => {
    const mount = canvasMountRef.current;
    if (!mount) return;

    const engine = new WorldEngine(
      mount,
      (nextTelemetry) => setTelemetry(nextTelemetry),
      (lost) => setContextLost(lost),
      () => setHudCollapsed((prev) => !prev),
      (nextCam: CameraMode) => setSettings((prev) => ({ ...prev, cameraMode: nextCam })),
      () => setSettings((prev) => ({ ...prev, soundEnabled: !prev.soundEnabled })),
    );
    engineRef.current = engine;

    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const handleUpdateSettings = useCallback((patch: Partial<WorldSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      engineRef.current?.applySettings(next);
      return next;
    });
  }, []);

  const handleResetBike = useCallback(() => {
    engineRef.current?.resetBikeToRoad();
  }, []);

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#0a0e14]">
      <div ref={canvasMountRef} className="absolute inset-0 h-full w-full" />

      {contextLost && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-[#0a0e14]/90 p-6 text-center">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">
              WebGL Context Interrupted
            </h2>
            <p className="mt-1 text-sm text-slate-300">
              Waiting for the browser graphics context to restore…
            </p>
          </div>
        </div>
      )}

      <ViewportHUD
        telemetry={telemetry}
        settings={settings}
        collapsed={hudCollapsed}
        onToggleCollapse={handleToggleCollapse}
        onUpdateSettings={handleUpdateSettings}
        onResetBike={handleResetBike}
      />
    </div>
  );
}
