import { type TargetBlockInfo } from './types';
import { BlockId, getBlockLightEmission, isAmethystBlock, isOpaque, isPowderSnow } from '../voxel/BlockRegistry';
import { MAX_Y, MIN_Y } from '../voxel/Chunk';
import { type ViewmodelUseAction } from '../renderer/FirstPersonViewmodel';
import { getItemInteractionHint } from '../ui/HUD';
import { getCaveInteractionHint, getCaveTargetDetail } from '../systems/caves/CavesSystem';
import { BASE_FOV, SPYGLASS_FOV, SPYGLASS_ZOOM_RATE } from './GameSession';
import { firePlayerArrow } from './PlayerActions';
import { syncLoadedChunksWithSystems } from './WorldSession';
import { syncF3HudState } from './GameInput';
import { type Game } from './Game';

export function startFrames(game: Game): void {
  const loop = (nowMs: number) => {
    if (game.disposed) return;
    updateFrame(game, nowMs);
    if (!game.disposed) game.rafId = requestAnimationFrame(loop);
  };
  game.rafId = requestAnimationFrame(loop);
}

function updateFrame(game: Game, nowMs: number): void {
  const rawFrameMs = Math.max(0.01, nowMs - game.lastFrameTimeMs);
  game.lastFrameTimeMs = nowMs;
  const dt = Math.min(0.05, rawFrameMs / 1000);

  const isDead = game.survivalVitals.isDead;
  const isPaused = game.menuOverlay.isVisible() || game.resettingWorld || game.respawnPending;
  const modalOpen = game.hud.isInventoryOpen() || game.hud.isContainerOpen();
  game.mobileControls.setGameplayOverlayVisible(!isPaused && !modalOpen && !isDead);

  // 1. Fixed 20 TPS simulation clock
  game.advanceSimulation(rawFrameMs, isPaused);

  // 2. Intercept direct right-click on a targeted Axolotl (petting -> Regeneration I!)
  game.targetedAxolotl = null;
  if (!isPaused && !modalOpen && !isDead && game.input.isGameplayActive() && !game.spyglassActive) {
    const eye = game.player.getEyePosition();
    const look = game.player.getLookDirection();
    const hitAx = game.entityManager.raycastAxolotl(eye, look, 5.0);
    if (hitAx) {
      const axDist = Math.hypot(hitAx.x - eye[0], hitAx.y + 0.25 - eye[1], hitAx.z - eye[2]);
      const blockDist = game.player.targetHit ? game.player.targetHit.distance : Infinity;
      if (axDist <= blockDist + 0.35) {
        game.targetedAxolotl = hitAx;
        const selectedId = game.inventory.getSelectedSlot().blockId;
        if (selectedId !== BlockId.SPYGLASS && game.input.consumeRightClick()) {
          game.sound.unlock();
          hitAx.triggerHappyReaction();
          game.effects.spawnAxolotlHearts([hitAx.x, hitAx.y + 0.45, hitAx.z], 8);
          game.sound.playAxolotlChirp();
          game.statusEffects.addEffect('regeneration', 100, 0);
          game.statusEffects.removeEffect('mining_fatigue');
          game.hud.showToast('美西螈开心地摇了摇鳃羽！（生命恢复 I）', 'success', 1600);
        }
      }
    }
  }

  // 3. Synchronize Status Effects, Armor & Vitals modifiers into PlayerController
  const effectMods = game.statusEffects.getModifiers(game.player.inWater);
  const armorStats = game.inventory.getArmorStats();
  const heldId = game.inventory.getSelectedSlot().blockId as BlockId;

  // Cancel eating/bow cleanly if player released RMB, switched item, opened modal, or died
  if (
    isPaused ||
    modalOpen ||
    isDead ||
    !game.input.rightDown ||
    game.survivalVitals.getActiveUseSpec()?.itemId !== heldId
  ) {
    game.survivalVitals.cancelUseFood();
  }

  if (game.bowDrawing) {
    if (isPaused || modalOpen || isDead || heldId !== BlockId.BOW) {
      game.bowDrawing = false;
      game.bowDrawSec = 0;
    } else if (game.input.rightDown) {
      game.bowDrawSec = Math.min(1.2, game.bowDrawSec + dt);
    } else {
      // Released Bow -> shoot Arrow!
      firePlayerArrow(game, Math.min(1, game.bowDrawSec / 0.9));
      game.bowDrawing = false;
      game.bowDrawSec = 0;
    }
  }

  game.player.setModifiers({
    speedMult: effectMods.speedMult,
    jumpBonusBlocks: effectMods.jumpBonusBlocks,
    miningSpeedMult: effectMods.miningSpeedMult,
    slowFalling: effectMods.slowFalling,
    dolphinsGrace: game.statusEffects.hasEffect('dolphins_grace'),
    usingItem: game.survivalVitals.isUsingFood() || game.bowDrawing,
    canSprint: game.survivalVitals.canSprint() && effectMods.blindness <= 0,
    isDead,
    hurtTilt: game.survivalVitals.hurtTilt,
    preventsFreeze: armorStats.preventsFreeze,
  });

  // 4. Player physics, visuals, entity interpolation & camera placement
  if (!isPaused) {
    game.survivalVitals.updateVisuals(dt);
    game.player.update(dt, game.input, game.inventory, game.playerWorldAccess);
    game.elapsedVisualSec += dt;
    game.entityManager.updateVisuals(dt, game.elapsedVisualSec, game.chunkManager);
    game.itemEntityManager.updateVisuals(
      dt,
      game.elapsedVisualSec,
      game.chunkManager,
      game.lastDayFactor,
    );
    updateAmbientFootstepAudio(game, dt);
  }
  game.player.applyToCamera(game.renderer.camera, game.playerWorldAccess);

  // Ensure Spyglass zoom/overlay closes when paused, in modal, dead, or in 3rd-person
  const spyglassZoom = !isPaused && !modalOpen && !isDead && game.player.isSpyglassZoomActive();
  game.setSpyglassActive(spyglassZoom);

  // Smooth optical FOV zoom for Spyglass (72° <-> 16°)
  const targetFov = spyglassZoom ? SPYGLASS_FOV : BASE_FOV;
  if (Math.abs(game.currentFov - targetFov) > 0.04) {
    const zoomAlpha = 1 - Math.exp(-SPYGLASS_ZOOM_RATE * dt);
    game.currentFov += (targetFov - game.currentFov) * zoomAlpha;
    if (Math.abs(game.currentFov - targetFov) <= 0.04) {
      game.currentFov = targetFov;
    }
    game.renderer.setFov(game.currentFov);
  }

  // 5. Spiral chunk streaming, unloading & scanning for Redstone/Fluid workstations
  if (!game.resettingWorld && !game.respawnPending) {
    game.chunkManager.update(game.player.posX, game.player.posZ);
    syncLoadedChunksWithSystems(game);
  }

  // 6. Atmosphere (Void Fog, Blindness, Camera-in-Block Guard, Storm, Night Vision) & Effects
  game.voxelMaterials.setNightVision(effectMods.nightVision);
  const weatherState = game.weatherSystem.getState();
  const atm = game.effects.updateWorldTime(
    game.worldTime,
    game.renderDistance,
    game.voxelMaterials,
    weatherState.stormIntensity,
    {
      cameraY: game.renderer.camera.position.y,
      eyesInOpaqueBlock: game.player.eyesInOpaqueBlock || game.player.cameraInOpaqueBlock,
      eyesInPowderSnow: game.player.eyesInPowderSnow,
      blindness: effectMods.blindness,
    },
  );
  game.lastDayFactor = atm.dayFactor;

  const activeTarget =
    !isPaused && !modalOpen && !isDead && !game.spyglassActive ? game.player.targetHit : null;
  game.effects.setTargetBlock(activeTarget ? activeTarget.blockPos : null);
  game.effects.setMiningProgress(
    !isPaused && !modalOpen && !isDead ? game.player.miningTarget : null,
    !isPaused && !modalOpen && !isDead ? game.player.miningProgress : 0,
  );
  game.effects.update(dt, game.renderer.camera.position);

  // 7. First-Person Viewmodel & Third-Person Articulated Player Avatar
  const eyePos = game.player.getEyePosition();
  const ex = Math.floor(eyePos[0]);
  const ey = Math.max(MIN_Y, Math.min(MAX_Y, Math.floor(eyePos[1])));
  const ez = Math.floor(eyePos[2]);
  const eyeSkyLight = game.chunkManager.getSkyLight(ex, ey, ez);
  const eyeBlockLight = game.chunkManager.getBlockLight(ex, ey, ez);
  const lookDelta = game.player.consumeLookDelta();

  let useAction: ViewmodelUseAction = 'none';
  let useProgress = 0;
  const activeFood = game.survivalVitals.getActiveUseSpec();
  if (activeFood) {
    useAction = activeFood.isDrink ? 'drink' : 'eat';
    useProgress = game.survivalVitals.getUseProgress();
  } else if (game.bowDrawing) {
    useAction = 'bow';
    useProgress = Math.min(1, game.bowDrawSec / 0.9);
  } else if (game.player.isSpyglassActive) {
    useAction = 'spyglass';
    useProgress = 1;
  }

  const camMode = game.player.getCameraMode();
  game.viewmodel.setUseState(useAction, useProgress);
  game.viewmodel.update({
    dt,
    cameraMode: camMode,
    heldItemId: heldId,
    selectedSlotIndex: game.inventory.selectedHotbarIndex,
    horizSpeed: game.player.horizSpeed,
    grounded: game.player.grounded,
    isFlying: game.player.isFlying,
    isSprinting: game.player.isSprinting,
    isSneaking: game.player.isSneaking,
    isMining: !isPaused && !modalOpen && !isDead && game.player.miningProgress > 0,
    currentFov: game.currentFov,
    spyglassActive: game.player.isSpyglassActive,
    lookDeltaYaw: lookDelta.dYaw,
    lookDeltaPitch: lookDelta.dPitch,
    skyLight: eyeSkyLight,
    blockLight: eyeBlockLight,
    dayFactor: atm.dayFactor,
    nightVision: effectMods.nightVision,
  });
  game.renderer.setOverlayVisible(game.viewmodel.isVisible() && !isDead);

  game.playerAvatar.update({
    dt,
    cameraMode: camMode,
    posX: game.player.posX,
    posY: game.player.posY,
    posZ: game.player.posZ,
    velX: game.player.velX,
    velY: game.player.velY,
    velZ: game.player.velZ,
    yaw: game.player.yaw,
    pitch: game.player.pitch,
    grounded: game.player.grounded,
    isFlying: game.player.isFlying,
    isSneaking: game.player.isSneaking,
    isSprinting: game.player.isSprinting,
    inWater: game.player.inWater,
    isMining: !isPaused && !modalOpen && !isDead && game.player.miningProgress > 0,
    heldItemId: heldId,
    spyglassActive: game.player.isSpyglassActive,
    useAction,
    useProgress,
    invisible: effectMods.invisible,
    skyLight: eyeSkyLight,
    blockLight: eyeBlockLight,
    dayFactor: atm.dayFactor,
    nightVision: effectMods.nightVision,
  });

  // 8. Synchronize HUD state, Survival Vitals bars, Status Effects, Overlays & Contextual Hints
  syncF3HudState(game);
  const targetInfo = buildTargetBlockInfo(game);
  const vitalsHud = game.survivalVitals.getHUDState();
  game.hud.updateSurvivalVitals(vitalsHud, armorStats.defense, game.gameMode, {
    hasPoison: effectMods.hasPoison,
    hasWither: effectMods.hasWither,
    hasHunger: effectMods.hasHunger,
    underwater: game.player.eyesInWater,
    nausea: effectMods.nausea,
    suffocating: game.player.eyesInOpaqueBlock && game.gameMode === 'survival',
  });
  game.hud.updateStatusEffects(game.statusEffects.getActiveEffects());
  game.hud.setMiningProgress(
    !isPaused && !modalOpen && !isDead ? game.player.miningProgress : 0,
    activeTarget !== null,
  );
  game.hud.setPlayerFlags({
    flying: game.player.isFlying,
    sneaking: game.player.isSneaking,
    underwater: game.player.cameraInWater,
    onFire: game.survivalVitals.fireTicks > 0 && game.gameMode === 'survival',
    nausea: effectMods.nausea,
    suffocating: game.player.eyesInOpaqueBlock && game.gameMode === 'survival',
    cameraMode: camMode,
  });
  const combinedFreeze =
    game.gameMode === 'survival'
      ? Math.max(game.player.freezeProgress, vitalsHud.freezeProgress)
      : game.player.freezeProgress;
  game.hud.setFreezeProgress(combinedFreeze);

  const crosshairVisible =
    game.input.isGameplayActive() &&
    !isPaused &&
    !modalOpen &&
    !isDead &&
    !game.spyglassActive &&
    camMode !== 'third_front';
  game.hud.setCrosshairVisible(crosshairVisible);

  let activeHint: string | null = null;
  if (crosshairVisible) {
    if (game.targetedAxolotl && heldId !== BlockId.SPYGLASS) {
      activeHint = '右键 抚摸美西螈';
    } else {
      const itemHint = getItemInteractionHint(
        heldId,
        activeTarget ? activeTarget.blockId : null,
        targetInfo?.meta ?? 0,
        activeTarget?.normal,
      );
      if (itemHint) {
        activeHint = itemHint;
      } else if (activeTarget) {
        const caveHint = getCaveInteractionHint(
          activeTarget.blockId,
          targetInfo?.meta ?? 0,
          heldId,
          activeTarget.normal[1],
        );
        if (caveHint) {
          activeHint = caveHint;
        } else if (targetInfo?.interactionHint) {
          activeHint = game.player.isSneaking
            ? 'Shift+右键 放置方块'
            : targetInfo.interactionHint;
        }
      }
    }
  }
  game.hud.setInteractionHint(activeHint);

  // 9. Render GPU frame (Pass 1 World + Pass 2 Overlay Viewmodel)
  game.chunkManager.prepareFrame(game.renderer.camera);
  game.renderer.render();

  // 10. Update F3 DebugOverlay telemetry
  game.debugOverlay.update(
    {
      frameTimeMs: rawFrameMs,
      renderStats: game.renderer.getRenderStats(),
      loadedChunks: game.chunkManager.loadedChunks,
      loadedSubChunks: game.chunkManager.loadedSubChunks,
      playerPos: game.player.getPosition(),
      playerYaw: game.player.yaw,
      playerPitch: game.player.pitch,
      gameMode: game.gameMode,
      worldTick: game.worldTick,
      redstoneTick: game.getGameTick(),
      worldTime: game.worldTime,
      isFlying: game.player.isFlying,
      isSneaking: game.player.isSneaking,
      grounded: game.player.grounded,
      inWater: game.player.inWater,
      inPowderSnow: game.player.inPowderSnow,
      onCaveVine: game.player.onCaveVine,
      wearingSnowBoots: game.player.wearingSnowBoots,
      freezeProgress: combinedFreeze,
      entityCount: game.entityManager.getCount(),
      cameraMode: camMode,
      health: vitalsHud.health,
      maxHealth: vitalsHud.maxHealth,
      food: vitalsHud.foodLevel,
      air: vitalsHud.air,
      armor: armorStats.defense,
      activeEffectsCount: game.statusEffects.getCount(),
      itemEntityCount: game.itemEntityManager.getCount(),
      projectileCount: game.projectileManager.getCount(),
      targetBlock: targetInfo,
      redstoneSim: game.redstoneEngine.getSimState(),
      weatherState,
      oxidationSpeed: game.copperSystem.getOxidationSpeed(),
    },
    nowMs,
  );
}

/** Plays gentle procedural footsteps on Amethyst crystals and Powder Snow / Snow blocks. */
function updateAmbientFootstepAudio(game: Game, dt: number): void {
  if (game.stepSoundCooldown > 0) {
    game.stepSoundCooldown = Math.max(0, game.stepSoundCooldown - dt);
  }
  if (game.player.isFlying || game.survivalVitals.isDead || game.stepSoundCooldown > 0) return;
  const horizSpeed = Math.hypot(game.player.velX, game.player.velZ);
  if (horizSpeed < 0.7) return;

  const fx = Math.floor(game.player.posX);
  const fy = Math.floor(game.player.posY - 0.15);
  const fz = Math.floor(game.player.posZ);
  const belowId = game.chunkManager.getBlock(fx, fy, fz);

  if (game.player.inPowderSnow || belowId === BlockId.SNOW_BLOCK || isPowderSnow(belowId)) {
    game.sound.playSnowStep();
    game.stepSoundCooldown = 0.42;
  } else if (game.player.grounded && isAmethystBlock(belowId)) {
    game.sound.playAmethystChime();
    game.stepSoundCooldown = 0.52;
  }
}

function buildTargetBlockInfo(game: Game): TargetBlockInfo | null {
  const hit = game.player.targetHit;
  if (!hit) return null;
  const [x, y, z] = hit.blockPos;
  const rsInfo = game.redstoneEngine.getRedstoneDebugInfo(x, y, z);
  const copperInfo = game.copperSystem.getCopperDebugInfo(hit.blockId);
  const caveDetail = getCaveTargetDetail(hit.blockId, rsInfo.meta);

  const [lx, ly, lz] = isOpaque(hit.blockId) ? hit.placePos : hit.blockPos;
  const skyLight = game.chunkManager.getSkyLight(lx, ly, lz);
  const blockLight = Math.max(
    game.chunkManager.getBlockLight(lx, ly, lz),
    getBlockLightEmission(hit.blockId, rsInfo.meta),
  );

  return {
    x,
    y,
    z,
    blockId: hit.blockId,
    meta: rsInfo.meta,
    skyLight,
    blockLight,
    power: rsInfo.rawPower,
    strongPower: rsInfo.strongPower,
    weakPower: rsInfo.weakPower,
    signal: rsInfo.signal,
    faceNormal: hit.normal,
    interactionHint: rsInfo.interactionHint,
    copperStage: copperInfo?.stage,
    copperStageName: copperInfo?.stageName,
    copperWaxed: copperInfo?.waxed,
    caveDetail,
  };
}
