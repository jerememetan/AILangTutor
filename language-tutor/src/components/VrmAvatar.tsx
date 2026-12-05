import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import * as THREE from 'three';
import type { VRM } from '@pixiv/three-vrm';

import { avatarMotionSettings } from '../data/avatarMotionSettings';
import type { AvatarActionOutcome, AvatarPosition, AvatarState } from '../lesson/room-state';
import createVrmActions, { stageOffsets } from './createVrmActions';
import createVrmModelCache, { type LoadedVrm } from './vrmModelCache';

const noPreloads: string[] = [];
export type ModelStatus = 'loading' | 'ready' | 'unavailable';
export type AvatarFraming = 'call' | 'stage';

type VrmAvatarProps = {
  src?: string;
  previewId?: string;
  preloadSources?: string[];
  onPreviewReady?: (id: string) => void;
  pickerRotation?: RefObject<number>;
  framing?: AvatarFraming;
  mouth?: RefObject<number>;
  onModelStatus?: (status: ModelStatus) => void;
  avatarState?: AvatarState;
  actionReady?: boolean;
  onAvatarActionStart?: (id: string) => void;
  onAvatarActionEnd?: (id: string, outcome: AvatarActionOutcome) => void;
};

/** Loads a local VRM and renders an animated tutor into its host element. */
export default function VrmAvatar({
  src,
  previewId,
  preloadSources = noPreloads,
  onPreviewReady,
  pickerRotation,
  framing,
  mouth,
  onModelStatus,
  avatarState,
  actionReady = true,
  onAvatarActionStart,
  onAvatarActionEnd,
}: VrmAvatarProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewer = useRef<{
    subject: THREE.Group;
    cache: ReturnType<typeof createVrmModelCache>;
    prepare?: (avatar: VRM) => void;
    draw: () => void;
    resize: () => void;
    model?: LoadedVrm;
    source?: string;
  } | null>(null);
  const inPicker = Boolean(previewId);
  const [loaded, setLoaded] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const actionInput = useRef({ avatarState, actionReady, onAvatarActionStart, onAvatarActionEnd });
  const handledAction = useRef<string>(undefined);

  useLayoutEffect(() => {
    actionInput.current = { avatarState, actionReady, onAvatarActionStart, onAvatarActionEnd };
    const action = avatarState?.action;
    if (unavailable && action?.status === 'queued' && action.id !== handledAction.current) {
      handledAction.current = action.id;
      onAvatarActionEnd?.(action.id, 'unavailable');
    }
  }, [avatarState, actionReady, onAvatarActionStart, onAvatarActionEnd, unavailable]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (window.location.protocol === 'file:') {
      setUnavailable(true);
      onModelStatus?.('unavailable');
      return;
    }
    let frameId = 0;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(29, 1, 0.1, 100);
    camera.position.set(0, 1.35, 3.7);
    camera.lookAt(0, 1.15, 0);
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    } catch {
      setUnavailable(true);
      onModelStatus?.('unavailable');
      return;
    }
    const subject = new THREE.Group();
    const warmupTarget = inPicker ? new THREE.WebGLRenderTarget(1, 1) : undefined;
    const warmed = new WeakSet<VRM>();
    const state = {
      subject,
      cache: createVrmModelCache(inPicker),
      draw: () => renderer.render(scene, camera),
      resize,
      prepare: warmupTarget
        ? (avatar: VRM) => {
            if (warmed.has(avatar)) return;
            // Upload textures and geometry on the same renderer, off the visible canvas.
            subject.visible = false;
            scene.add(avatar.scene);
            const previousTarget = renderer.getRenderTarget();
            try {
              renderer.setRenderTarget(warmupTarget);
              renderer.render(scene, camera);
              warmed.add(avatar);
            } finally {
              renderer.setRenderTarget(previousTarget);
              scene.remove(avatar.scene);
              subject.visible = true;
            }
          }
        : undefined,
    };
    viewer.current = state;
    scene.add(subject);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    host.appendChild(renderer.domElement);
    scene.add(new THREE.HemisphereLight(0xffffff, 0xc8b6a6, 2.1));
    const key = new THREE.DirectionalLight(0xfff3e7, 2.6);
    key.position.set(-2.5, 4, 4);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xd8e8ff, 0.8);
    fill.position.set(3, 1.5, -2);
    scene.add(fill);
    const lens = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let laneScale = 1;
    const stageX = (position: AvatarPosition) => stageOffsets[position] * laneScale;

    function resize() {
      if (!host || !host.clientWidth || !host.clientHeight) return;
      camera.aspect = host.clientWidth / host.clientHeight;
      if (inPicker) {
        const distance = Math.max(4.65, 1.85 / camera.aspect);
        camera.position.set(0, 1.16, distance);
        camera.lookAt(0, 1.03, 0);
      } else if (framing) {
        const avatar = viewer.current?.model?.avatar;
        const head = avatar?.humanoid.getNormalizedBoneNode('head');
        const hips = avatar?.humanoid.getNormalizedBoneNode('hips');
        const headHeight = head ? subject.worldToLocal(head.getWorldPosition(new THREE.Vector3())).y : 1.7;
        const hipHeight = hips ? subject.worldToLocal(hips.getWorldPosition(new THREE.Vector3())).y : 0.91;
        const top = Math.max(headHeight + 0.22, 2.11);
        const bottom = Math.min(hipHeight - 0.04, top - 0.94);
        const target = (top + bottom) / 2;
        const fit = Math.max((top - bottom) / 2, 0.44 / camera.aspect);
        const distance = fit / lens + .22;
        // Shorten the steps on narrow screens so the close-up can stay fixed.
        laneScale = Math.min(1, distance * lens * camera.aspect * .40 / stageOffsets.right);
        camera.position.set(0, target, distance);
        camera.lookAt(0, target, 0);
      }
      camera.updateProjectionMatrix();
      renderer.setSize(host.clientWidth, host.clientHeight, false);
    }
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const clock = new THREE.Clock();
    let elapsed = 0;
    let pickerElapsed = 0;
    let lastModel: LoadedVrm | undefined;
    let motion: ReturnType<typeof createVrmActions> | undefined;
    let playing: { id: string; clip: ReturnType<ReturnType<typeof createVrmActions>['start']> } | undefined;
    const { pickerAngleDegrees, amplitudeDegrees, periodSeconds } = avatarMotionSettings.stageTurn;
    const baseAngle = inPicker ? THREE.MathUtils.degToRad(pickerAngleDegrees) : 0;
    const swayAngle = THREE.MathUtils.degToRad(amplitudeDegrees);
    const radiansPerSecond = periodSeconds > 0 ? (2 * Math.PI) / periodSeconds : 0;
    const render = () => {
      frameId = window.requestAnimationFrame(render);
      const frameDelta = clock.getDelta();
      const delta = inPicker ? Math.min(frameDelta, 0.05) : frameDelta;
      elapsed += delta;
      subject.rotation.y = inPicker
        ? baseAngle + (pickerRotation?.current ?? 0)
        : Math.sin(elapsed * radiansPerSecond) * swayAngle;
      const model = viewer.current?.model;
      pickerElapsed = model === lastModel && !reducedMotion.matches ? pickerElapsed + delta : 0;
      if (model !== lastModel && framing === 'stage') {
        motion = model && createVrmActions(model.avatar, subject, camera.position);
        playing = undefined;
      }
      lastModel = model;
      const { avatarState: room, actionReady: ready, onAvatarActionEnd: report } = actionInput.current;
      const action = room?.action;
      if (ready && motion && room && action?.status === 'queued' && action.id !== handledAction.current && !playing) {
        handledAction.current = action.id;
        if (reducedMotion.matches) report?.(action.id, 'unavailable');
        else {
          subject.position.x = stageX(room.position);
          playing = { id: action.id, clip: motion.start(action.name, room.position, stageX) };
          actionInput.current.onAvatarActionStart?.(action.id);
        }
      }
      if (playing && (!room || reducedMotion.matches)) {
        motion?.reset();
        subject.position.x = stageX(room?.position ?? 'center');
        report?.(playing.id, 'unavailable');
        playing = undefined;
      }
      if (!playing && action?.status !== 'queued') subject.position.x = stageX(room?.position ?? 'center');
      model?.updateMotion(inPicker ? pickerElapsed : elapsed, delta, mouth?.current ?? 0, playing && (() => {
        if (!playing?.clip.update(delta)) return;
        const finished = playing;
        motion?.reset();
        subject.position.x = stageX(finished.clip.destination);
        playing = undefined;
        report?.(finished.id, 'completed');
      }));
      state.draw();
    };
    render();

    return () => {
      window.cancelAnimationFrame(frameId);
      observer.disconnect();
      viewer.current = null;
      subject.clear();
      state.cache.retain([]);
      warmupTarget?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [inPicker, pickerRotation, framing, mouth, onModelStatus]);

  useEffect(() => {
    const state = viewer.current;
    if (!state) {
      if (previewId) onPreviewReady?.(previewId);
      return;
    }
    const { subject, cache } = state;
    let cancelled = false;
    const warmupTimers: number[] = [];
    cache.retain([state.source, src, ...preloadSources]);

    const showTutor = async () => {
      const model = src ? await cache.get(src) : undefined;
      if (cancelled) return;

      subject.clear();
      state.model = model;
      state.source = model ? src : undefined;
      if (model) {
        subject.add(model.avatar.scene);
        if (inPicker) model.updateMotion(0, 0, 0);
        if (framing) state.resize();
      }
      if (previewId) {
        if (pickerRotation) pickerRotation.current = 0;
        subject.rotation.y = THREE.MathUtils.degToRad(avatarMotionSettings.stageTurn.pickerAngleDegrees);
      }
      state.draw();
      setLoaded(Boolean(model));
      setUnavailable(!model);
      onModelStatus?.(model ? 'ready' : 'unavailable');
      if (previewId) onPreviewReady?.(previewId);

      cache.retain([src, ...preloadSources]);
      const warmAfter = performance.now() + 300;
      for (const neighbor of preloadSources) {
        if (cancelled) break;
        const upcoming = await cache.get(neighbor);
        if (!cancelled && upcoming && upcoming !== state.model) {
          // Keep background GPU uploads outside the visible tutor reveal.
          const delay = Math.max(0, warmAfter - performance.now()) + warmupTimers.length * 32;
          warmupTimers.push(window.setTimeout(() => state.prepare?.(upcoming.avatar), delay));
        }
      }
    };

    void showTutor();
    return () => {
      cancelled = true;
      warmupTimers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [src, previewId, preloadSources, onPreviewReady, inPicker, pickerRotation, framing, onModelStatus]);

  return (
    <div
      ref={hostRef}
      className={`vrm-avatar ${loaded ? 'vrm-ready' : ''} ${unavailable ? 'vrm-unavailable' : ''}`}
      aria-label="Animated 3D tutor"
    >
      {!loaded && <span className="avatar-load-state" role="status">
        {unavailable ? '3D tutor unavailable. Please reload to try again.' : 'Loading 3D tutor…'}
      </span>}
    </div>
  );
}
