/**
 * Shared physical dimensions and movement constants for the voxel player controller.
 * Values are preserved verbatim from the original single-file PlayerController.
 */

import { MIN_Y } from '../voxel/Chunk';

// Player physical AABB dimensions
export const PLAYER_WIDTH = 0.6;
export const PLAYER_HALF_WIDTH = PLAYER_WIDTH / 2; // 0.3
export const PLAYER_HEIGHT = 1.8;
export const PLAYER_EYE_HEIGHT_STAND = 1.62;
export const PLAYER_EYE_HEIGHT_SNEAK = 1.32;
export const PLAYER_REACH = 6.0;
export const AUTO_STEP_HEIGHT = 0.55;

// Physics constants
export const WALK_SPEED = 4.6;
export const SPRINT_SPEED_MULT = 1.3;
export const SNEAK_SPEED = 1.5;
export const WATER_MOVE_SPEED = 2.6;
export const LAVA_MOVE_SPEED = 1.85;
export const FLY_SPEED = 10.5;
export const FLY_VERTICAL_SPEED = 8.2;

export const GRAVITY = -28.0;
export const JUMP_VELOCITY = 8.95; // Clears >1.35 blocks cleanly
export const BASE_JUMP_HEIGHT = (JUMP_VELOCITY * JUMP_VELOCITY) / (2 * -GRAVITY);
export const TERMINAL_FALL_SPEED = -48.0;
export const HARD_VOID_FLOOR_Y = MIN_Y - 80; // -144 clamp so posY never diverges to -Infinity

export const WATER_GRAVITY = -6.5;
export const WATER_SWIM_UP_ACCEL = 22.0;
export const WATER_MAX_UP_SPEED = 4.2;
export const WATER_MAX_SINK_SPEED = -3.8;
export const WATER_SURFACE_HOP_SPEED = 6.6;

export const LAVA_GRAVITY = -5.0;
export const LAVA_MAX_SINK_SPEED = -2.2;
export const LAVA_SWIM_UP_SPEED = 2.6;

export const SLOW_FALLING_GRAVITY_MULT = 0.16;
export const SLOW_FALLING_MAX_FALL_SPEED = -2.0;

export const COBWEB_SPEED_MULT = 0.25;
export const COBWEB_MAX_FALL_SPEED = -1.1;
export const HONEY_SPEED_MULT = 0.4;
export const HONEY_JUMP_MULT = 0.5;
export const HONEY_WALL_SLIDE_SPEED = -1.8;
export const USING_ITEM_SPEED_MULT = 0.3;

// Phase 4: Powder Snow sinking/freezing & Cave Vine / Ladder climbing constants
export const POWDER_SNOW_GRAVITY_MULT = 0.25;
export const POWDER_SNOW_MAX_SINK_SPEED = -1.2;
export const POWDER_SNOW_SPEED_MULT = 0.38;
export const POWDER_SNOW_WADE_JUMP_VELOCITY = 4.6;
export const POWDER_SNOW_BOOTS_CLIMB_SPEED = 4.6;
export const POWDER_SNOW_FREEZE_DURATION = 7.0; // aligned to 140t (7s) MC 1.17 SurvivalVitals ramp
export const POWDER_SNOW_THAW_DURATION = 3.5;

export const CLIMB_SPEED = 3.2;
export const CLIMB_DESCEND_SPEED = -1.5;
export const CLIMB_MOVE_MULT = 0.78;

export const DOUBLE_TAP_SPACE_WINDOW = 0.3; // seconds
export const DOUBLE_TAP_SPRINT_WINDOW = 0.3; // seconds

export const COLLISION_EPS = 1e-4;
export const MAX_SUBSTEP_DIST = 0.22;
export const MAX_PHYSICS_DT = 0.05;
export const CREATIVE_BREAK_COOLDOWN = 0.2;
export const SURVIVAL_REBREAK_COOLDOWN = 0.1;
export const PLACE_REPEAT_COOLDOWN = 0.22;
