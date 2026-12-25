export type GamepadButtonKey =
  | 'A'
  | 'B'
  | 'X'
  | 'Y'
  | 'LB'
  | 'RB'
  | 'Start'
  | 'Select'
  | 'L3'
  | 'R3'
  | 'up'
  | 'down'
  | 'left'
  | 'right';

export interface GamepadButtons {
  A: boolean;
  B: boolean;
  X: boolean;
  Y: boolean;
  LB: boolean;
  RB: boolean;
  Start: boolean;
  Select: boolean;
  L3: boolean;
  R3: boolean;
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
}

export interface GamepadAxes {
  leftX: number;
  leftY: number;
  rightX: number;
  rightY: number;
}

export interface GamepadTriggers {
  left: number;
  right: number;
}

export interface GamepadState {
  sequence: number;
  buttons: GamepadButtons;
  axes: GamepadAxes;
  triggers: GamepadTriggers;
}

export function createNeutralGamepadState(sequence = 0): GamepadState {
  return {
    sequence,
    buttons: {
      A: false,
      B: false,
      X: false,
      Y: false,
      LB: false,
      RB: false,
      Start: false,
      Select: false,
      L3: false,
      R3: false,
      up: false,
      down: false,
      left: false,
      right: false,
    },
    axes: {
      leftX: 0,
      leftY: 0,
      rightX: 0,
      rightY: 0,
    },
    triggers: {
      left: 0,
      right: 0,
    },
  };
}

export function isNeutralGamepadState(state: GamepadState): boolean {
  if (Object.values(state.buttons).some(Boolean)) {
    return false;
  }
  const { leftX, leftY, rightX, rightY } = state.axes;
  const { left, right } = state.triggers;
  return (
    Math.abs(leftX) < 0.01 &&
    Math.abs(leftY) < 0.01 &&
    Math.abs(rightX) < 0.01 &&
    Math.abs(rightY) < 0.01 &&
    left < 0.01 &&
    right < 0.01
  );
}

export function clampAxis(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.max(-1, Math.min(1, value));
  return Math.abs(clamped) < 0.02 ? 0 : Number(clamped.toFixed(3));
}

export function clampTrigger(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.max(0, Math.min(1, value));
  return clamped < 0.02 ? 0 : Number(clamped.toFixed(3));
}
