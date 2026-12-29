/**
 * The build emits no stylesheet, so the Mod brings this one itself (see
 * mod-system.md §7). Colours come from the shell's theme variables, which the
 * panel inherits; only the mock phone body is painted unconditionally dark.
 *
 * The phone is laid out at a fraction of its own size (see layout.ts). The
 * panel sets that fraction as --lore-reader-scale on the screen; every length
 * of the mock phone here follows it, so that the status bar and the cutout
 * keep their share of the screen at any size.
 */
export const STYLES = `
.lp-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.lp-stage {
  display: flex;
  flex: 1;
  min-height: 0;
  padding: 14px;
  background: var(--lore-surface-container);
}

/* Measured to fit the phone; the stage's padding stays outside it. */
.lp-room {
  display: flex;
  flex: 1;
  align-self: stretch;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 0;
}

/* Screen size, bezel and radius come from the device table and the fit, inline. */
.lp-phone {
  flex: none;
  box-sizing: content-box;
  background: #1b1d21;
  box-shadow:
    0 10px 28px rgb(0 0 0 / 28%),
    inset 0 0 0 2px #3a3d44;
}

.lp-screen {
  --lp-k: var(--lore-reader-scale, 1);
  position: relative;
  overflow: hidden;
  border-radius: calc(42px * var(--lp-k));
  background: var(--lore-surface);
  color: var(--lore-on-surface);
  /* The reading measure reads its width from here, as on a real phone. */
  container-type: inline-size;
}

.lp-status {
  position: relative;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  /* How far down the time starts comes from the panel: a tall bar keeps it at
     the top beside the cutout, a short one centres it. */
  padding: 0 calc(30px * var(--lp-k)) 0 calc(34px * var(--lp-k));
  background: var(--lore-surface-lowest);
  color: var(--lore-on-surface);
  font-size: calc(15px * var(--lp-k));
  font-weight: 600;
  line-height: 1;
}

.lp-status-icons {
  width: calc(54px * var(--lp-k));
  height: calc(14px * var(--lp-k));
}

.lp-cutout {
  position: absolute;
  left: 50%;
  background: #0b0c0e;
  transform: translateX(-50%);
}
.lp-cutout--notch {
  top: 0;
  width: calc(160px * var(--lp-k));
  height: calc(26px * var(--lp-k));
  border-radius: 0 0 calc(18px * var(--lp-k)) calc(18px * var(--lp-k));
}
.lp-cutout--punch {
  top: calc(9px * var(--lp-k));
  width: calc(14px * var(--lp-k));
  height: calc(14px * var(--lp-k));
  border-radius: 50%;
}
.lp-cutout--island {
  top: calc(11px * var(--lp-k));
  width: calc(124px * var(--lp-k));
  height: calc(36px * var(--lp-k));
  border-radius: calc(20px * var(--lp-k));
}

.lp-reader {
  position: relative;
}

/* The mirror's own element, filling the reading area. */
.lp-mount {
  position: absolute;
  inset: 0;
}

.lp-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 36px 30px;
  background: var(--lore-surface);
  color: var(--lore-muted);
  font-size: 14px;
  line-height: 1.8;
  text-align: center;
}

.lp-controls {
  display: grid;
  flex: none;
  gap: 10px;
  padding: 10px 14px 12px;
  border-top: 1px solid var(--lore-border);
}

.lp-row {
  display: grid;
  gap: 5px;
}

.lp-row-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  color: var(--lore-muted);
  font-size: 12px;
}

.lp-caption {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

/* A row of toggle buttons, drawn like the typography panel's segmented controls. */
.lp-seg {
  display: flex;
  gap: 3px;
  padding: 3px;
  border-radius: var(--lore-radius-md);
  background: var(--lore-surface-container);
}
.lp-seg button {
  display: block;
  flex: 1;
  min-width: 0;
  min-height: 28px;
  padding: 0 4px;
  overflow: hidden;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--lore-muted);
  font-size: 12px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.lp-seg button[aria-pressed="true"] {
  background: var(--lore-surface-lowest);
  color: var(--lore-primary);
  font-weight: 600;
  box-shadow: 0 1px 3px rgb(0 0 0 / 10%);
}
@media (hover: hover) {
  .lp-seg button:hover:not([aria-pressed="true"]) {
    background: var(--lore-accent-soft);
  }
}
`;
