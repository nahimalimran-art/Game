/**
 * Minimal Animated Motorsport Telemetry HUD & Collapsible Control Dock.
 *
 * Uses solid semi-transparent rgba(...) surfaces (never CSS backdrop-filter
 * over WebGL so GPU/software rendering remains fast and crisp).
 */

import { ChevronDown, ChevronUp, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import {
  QUALITY_PRESETS,
  type CameraMode,
  type DebugTelemetry,
  type QualityPresetId,
  type WorldSettings,
} from '../engine/config';

interface ViewportHUDProps {
  telemetry: DebugTelemetry;
  settings: WorldSettings;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onUpdateSettings: (patch: Partial<WorldSettings>) => void;
  onResetBike: () => void;
}

function formatTimeOfDay(hours: number): string {
  const h = Math.floor(hours);
  const m = Math.round((hours - h) * 60);
  const mm = m === 60 ? 0 : m;
  const hh = m === 60 ? h + 1 : h;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function ViewportHUD({
  telemetry,
  settings,
  collapsed,
  onToggleCollapse,
  onUpdateSettings,
  onResetBike,
}: ViewportHUDProps) {
  // SVG RPM arc math (sweeps 220° from bottom-left to bottom-right)
  const maxRpm = 12000;
  const rpmFrac = Math.max(0, Math.min(1, telemetry.rpm / maxRpm));
  const arcRadius = 48;
  const circumference = 2 * Math.PI * arcRadius;
  const arcSpan = circumference * (220 / 360);
  const arcOffset = arcSpan * (1 - rpmFrac);
  const isRedline = telemetry.rpm > 9800;

  const surfaceText =
    telemetry.isAirborne
      ? 'Airborne'
      : telemetry.roadSurface === 'asphalt'
        ? `Asphalt · ${telemetry.bankDeg >= 0 ? '+' : ''}${telemetry.bankDeg.toFixed(1)}°`
        : telemetry.roadSurface === 'ramp'
          ? 'Jump ramp'
          : telemetry.roadSurface === 'dirt'
            ? 'Ridge trail'
            : telemetry.roadSurface === 'shallow'
              ? 'Shallow water'
              : telemetry.roadSurface === 'snow'
                ? 'Alpine snow'
                : telemetry.roadSurface === 'rock'
                  ? 'Granite rock'
                  : 'Meadow dirt';

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between p-4 sm:p-5">
      {/* ── Top Row: Minimal Debug Counters (Left) + Elevation & Lean Gauge (Right) ── */}
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-2">
          <div
            className="pointer-events-auto rounded-lg border border-white/12 px-3.5 py-2.5 shadow-lg"
            style={{ backgroundColor: 'rgba(10, 14, 20, 0.78)' }}
          >
            <div className="flex items-baseline gap-2.5">
              <h1 className="font-display text-sm font-semibold tracking-tight text-white">
                Alpine Horizon
              </h1>
              <span className="text-[10px] text-amber-400/90 font-mono-hud">
                Enduro 450
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-slate-300 font-mono-hud">
              <span>
                <strong className="text-amber-400 font-semibold">{telemetry.fps}</strong> FPS
              </span>
              <span aria-hidden="true" className="text-white/25">·</span>
              <span>{telemetry.activeChunks} chunks</span>
              <span aria-hidden="true" className="text-white/25">·</span>
              <span>{telemetry.drawCalls} draws</span>
              <span aria-hidden="true" className="text-white/25">·</span>
              <span>{(telemetry.triangles / 1000).toFixed(0)}k tris</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onUpdateSettings({ soundEnabled: !settings.soundEnabled })}
            title={settings.soundEnabled ? 'Mute sound (M)' : 'Enable sound (M)'}
            aria-label={settings.soundEnabled ? 'Mute sound' : 'Enable sound'}
            className={`pointer-events-auto flex items-center gap-1.5 rounded-lg border px-2.5 py-2 text-[11px] font-medium shadow-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              settings.soundEnabled
                ? 'border-amber-400/40 text-amber-300 hover:bg-[#16212f] hover:text-amber-200'
                : 'border-white/12 text-slate-400 hover:bg-[#16212f] hover:text-white'
            }`}
            style={{ backgroundColor: 'rgba(10, 14, 20, 0.78)' }}
          >
            {settings.soundEnabled ? (
              <Volume2 className="h-3.5 w-3.5" />
            ) : (
              <VolumeX className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">{settings.soundEnabled ? 'Sound' : 'Muted'}</span>
          </button>
        </div>

        {/* Top-Right Elevation Meter & Live Lean-Angle / Tilt Gauge */}
        <div
          className="pointer-events-auto flex items-center gap-4 rounded-lg border border-white/12 px-3.5 py-2.5 shadow-lg"
          style={{ backgroundColor: 'rgba(10, 14, 20, 0.78)' }}
        >
          {/* Lean Angle Artificial Horizon Indicator */}
          <div className="flex flex-col items-center">
            <div className="relative h-7 w-14 overflow-hidden">
              <div
                className="absolute left-1/2 top-1/2 h-[2px] w-11 -translate-x-1/2 -translate-y-1/2 bg-amber-400 transition-transform duration-75"
                style={{ transform: `translate(-50%, -50%) rotate(${telemetry.leanDeg}deg)` }}
              />
              <div className="absolute left-1/2 top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/80 bg-[#0a0e14]" />
            </div>
            <div className="font-mono-hud text-[10px] text-slate-300">
              Lean <strong className="text-white">{Math.abs(telemetry.leanDeg)}°</strong>
            </div>
          </div>

          <div className="h-8 w-px bg-white/12" />

          {/* Elevation & Surface */}
          <div className="text-right">
            <div className="font-mono-hud text-sm font-semibold text-white leading-tight">
              {telemetry.elevationM}
              <span className="ml-0.5 text-[10px] font-normal text-slate-400">m elev</span>
            </div>
            <div className="mt-0.5 font-mono-hud text-[10px] text-amber-300/90 whitespace-nowrap">
              {surfaceText}
            </div>
          </div>
        </div>
      </div>

      {/* ── Bottom Row: Collapsible Control Dock (Center) + Animated Gauge Cluster (Right) ── */}
      <div className="relative flex items-end justify-between gap-4">
        {/* Spacer balances bottom-right gauge cluster on desktop */}
        <div className="hidden lg:block w-[180px] shrink-0" />

        {/* Collapsible Control Dock */}
        <div className="mx-auto flex flex-col items-center">
          <button
            type="button"
            onClick={onToggleCollapse}
            className="pointer-events-auto mb-1.5 flex items-center gap-1.5 rounded-t-md border border-b-0 border-white/15 px-3 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:bg-[#16212f] hover:text-white cursor-pointer whitespace-nowrap shrink-0"
            style={{ backgroundColor: 'rgba(10, 14, 20, 0.85)' }}
          >
            {collapsed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            <span>{collapsed ? 'Controls (H)' : 'Hide (H)'}</span>
          </button>

          {!collapsed && (
            <div
              className="pointer-events-auto w-full max-w-[820px] rounded-xl border border-white/12 px-4 py-2.5 shadow-2xl"
              style={{ backgroundColor: 'rgba(10, 14, 20, 0.85)' }}
            >
              <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2.5">
                {/* Quality Presets: Low / Medium / High / Ultra */}
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-slate-400">Quality</span>
                  <div className="flex items-center gap-0.5 rounded-lg bg-white/6 p-0.5">
                    {(['low', 'medium', 'high', 'ultra'] as QualityPresetId[]).map((id) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => onUpdateSettings({ quality: id })}
                        className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          settings.quality === id
                            ? 'bg-amber-500 text-slate-950'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {QUALITY_PRESETS[id].label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Camera Mode: Chase / Helmet / Orbit */}
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-slate-400">Cam</span>
                  <div className="flex items-center gap-0.5 rounded-lg bg-white/6 p-0.5">
                    {(
                      [
                        ['chase', 'Chase'],
                        ['helmet', 'Helmet'],
                        ['orbit', 'Orbit'],
                      ] as Array<[CameraMode, string]>
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => onUpdateSettings({ cameraMode: mode })}
                        className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          settings.cameraMode === mode
                            ? 'bg-white text-slate-950'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Sun Time Slider */}
                <label className="flex items-center gap-1.5 text-[11px] text-slate-300 whitespace-nowrap">
                  <span className="text-slate-400">Sun</span>
                  <input
                    type="range"
                    min={6.2}
                    max={19.4}
                    step={0.1}
                    value={settings.timeOfDay}
                    onChange={(e) => onUpdateSettings({ timeOfDay: Number(e.target.value) })}
                    className="hud-slider w-16"
                  />
                  <span className="font-mono-hud w-9 text-slate-200">
                    {formatTimeOfDay(settings.timeOfDay)}
                  </span>
                </label>

                {/* Wind Slider */}
                <label className="flex items-center gap-1.5 text-[11px] text-slate-300 whitespace-nowrap">
                  <span className="text-slate-400">Wind</span>
                  <input
                    type="range"
                    min={0.0}
                    max={2.0}
                    step={0.05}
                    value={settings.windStrength}
                    onChange={(e) => onUpdateSettings({ windStrength: Number(e.target.value) })}
                    className="hud-slider w-14"
                  />
                </label>

                {/* Master Volume Slider */}
                <label className="flex items-center gap-1.5 text-[11px] text-slate-300 whitespace-nowrap">
                  <span className="text-slate-400">Vol</span>
                  <input
                    type="range"
                    min={0.0}
                    max={1.0}
                    step={0.05}
                    value={settings.soundVolume}
                    onChange={(e) =>
                      onUpdateSettings({
                        soundVolume: Number(e.target.value),
                        soundEnabled: Number(e.target.value) > 0 ? true : settings.soundEnabled,
                      })
                    }
                    className="hud-slider w-14"
                  />
                </label>
              </div>

              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ autoDrive: !settings.autoDrive })}
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      settings.autoDrive
                        ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                        : 'border-white/12 bg-white/5 text-slate-300 hover:text-white'
                    }`}
                  >
                    Cruise
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ showIkDebug: !settings.showIkDebug })}
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      settings.showIkDebug
                        ? 'border-sky-400/70 bg-sky-500/20 text-sky-200'
                        : 'border-white/12 bg-white/5 text-slate-300 hover:text-white'
                    }`}
                  >
                    IK Rig
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ showChunkGrid: !settings.showChunkGrid })}
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      settings.showChunkGrid
                        ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                        : 'border-white/12 bg-white/5 text-slate-300 hover:text-white'
                    }`}
                  >
                    Chunks
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({ showWireframe: !settings.showWireframe })}
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      settings.showWireframe
                        ? 'border-emerald-400/70 bg-emerald-500/20 text-emerald-200'
                        : 'border-white/12 bg-white/5 text-slate-300 hover:text-white'
                    }`}
                  >
                    Wire
                  </button>
                  <button
                    type="button"
                    onClick={onResetBike}
                    className="flex items-center gap-1 rounded-md border border-white/12 bg-white/5 px-2 py-0.5 text-[11px] font-medium text-slate-300 transition-colors hover:bg-white/12 hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Reset</span>
                  </button>
                </div>

                <div className="hidden xl:flex items-center gap-1.5 text-[10px] text-slate-400 whitespace-nowrap">
                  <span>W/S Throttle/Brake</span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span>A/D Lean</span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span>Shift Nitro</span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span>Space Wheelie/Jump</span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span>C Cam</span>
                  <span aria-hidden="true" className="text-white/25">·</span>
                  <span>M Audio</span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Sleek Animated Digital Speedometer + SVG RPM Arc + Gear + Nitro Bar */}
        <div
          className="pointer-events-auto relative flex flex-col items-center rounded-xl border border-white/12 px-4 py-3 shadow-2xl shrink-0 w-[160px]"
          style={{ backgroundColor: 'rgba(10, 14, 20, 0.82)' }}
        >
          <div className="relative h-[106px] w-[124px]">
            <svg viewBox="0 0 120 120" className="h-full w-full overflow-visible">
              {/* Background Track Arc */}
              <circle
                cx="60"
                cy="60"
                r={arcRadius}
                fill="none"
                stroke="rgba(255,255,255,0.12)"
                strokeWidth="7"
                strokeLinecap="round"
                strokeDasharray={`${arcSpan} ${circumference}`}
                transform="rotate(160 60 60)"
              />
              {/* Animated Active RPM Arc */}
              <circle
                cx="60"
                cy="60"
                r={arcRadius}
                fill="none"
                stroke={isRedline ? '#ef4444' : telemetry.isBoosting ? '#38bdf8' : '#f59e0b'}
                strokeWidth="7"
                strokeLinecap="round"
                strokeDasharray={`${arcSpan} ${circumference}`}
                strokeDashoffset={arcOffset}
                transform="rotate(160 60 60)"
                className="transition-[stroke-dashoffset,stroke] duration-75"
              />
            </svg>

            {/* Centered Speedometer & Gear */}
            <div className="absolute inset-0 flex flex-col items-center justify-center pt-1">
              <div className="font-mono-hud text-3xl font-semibold leading-none text-white">
                {telemetry.speedKmh}
              </div>
              <div className="mt-0.5 text-[10px] font-medium text-slate-400">
                km/h
              </div>
              <div className="mt-1.5 flex items-center gap-1.5 text-[11px] font-mono-hud">
                <span className="text-slate-400">G</span>
                <span
                  className={`font-display text-sm font-bold leading-none ${
                    isRedline ? 'text-red-400' : 'text-amber-400'
                  }`}
                >
                  {telemetry.gear}
                </span>
                <span aria-hidden="true" className="text-white/25">·</span>
                <span className="text-slate-300">{(telemetry.rpm / 1000).toFixed(1)}k</span>
              </div>
            </div>
          </div>

          {/* Nitro Boost Energy Bar */}
          <div className="mt-1 w-full">
            <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono-hud">
              <span>Nitro</span>
              <span className={telemetry.isBoosting ? 'text-sky-300 font-medium' : 'text-slate-300'}>
                {telemetry.boostPct}%
              </span>
            </div>
            <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
              <div
                className={`h-full rounded-full transition-[width,background-color] duration-75 ${
                  telemetry.isBoosting ? 'bg-sky-400' : 'bg-amber-500'
                }`}
                style={{ width: `${telemetry.boostPct}%` }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
