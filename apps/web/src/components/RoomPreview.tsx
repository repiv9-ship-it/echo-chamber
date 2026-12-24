import { useEffect, useMemo, useRef, useState } from 'react';
import { sb } from '../lib/supabase';
import { useWorkspace } from '../lib/workspace';
import { deviceStatus } from '../lib/format';
import { sceneState } from '../lib/scene-state';
import type { RoomObject } from '../lib/types';
import { toSceneObject, RoomScene, type SceneDevice } from '../three/RoomScene';

/** Read-only live 3D view of a room: device status colours, open doors and equipment at risk. */
export function RoomPreview({ roomId, focusDeviceId, height = 260 }: { roomId: string; focusDeviceId?: string | null; height?: number }) {
  const ws = useWorkspace();
  const room = ws.rooms.find(r => r.id === roomId);
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<RoomScene | null>(null);
  const [objects, setObjects] = useState<RoomObject[]>([]);
  const [gen, setGen] = useState(0);
  const [failed, setFailed] = useState(false);
  const devices = useMemo(() => ws.devices.filter(d => d.room_id === roomId), [ws.devices, roomId]);

  useEffect(() => {
    let alive = true;
    void sb().from('room_objects').select('*').eq('room_id', roomId).then(r => { if (alive) setObjects((r.data ?? []) as RoomObject[]); });
    return () => { alive = false; };
  }, [roomId]);
  useEffect(() => {
    if (!host.current || !room) return;
    let s: RoomScene;
    try { s = new RoomScene(host.current, true); } catch { setFailed(true); return; }
    scene.current = s;
    s.setRoom(Number(room.width_m), Number(room.depth_m), Number(room.height_m), room.plan);
    setGen(g => g + 1);
    return () => { s.dispose(); scene.current = null; };
  }, [room?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    scene.current?.setObjects(objects.map(toSceneObject));
  }, [objects, gen]);
  const sceneDevices: SceneDevice[] = useMemo(() => devices.map(d => ({ id: d.id, name: d.name, status: deviceStatus(d), x: Number(d.pos_x), y: Number(d.pos_y), z: Number(d.pos_z), rotation: Number(d.rotation_y), placed: d.placed })), [devices]);
  useEffect(() => { scene.current?.setDevices(sceneDevices); scene.current?.select(focusDeviceId ?? null); }, [sceneDevices, objects, gen, focusDeviceId]);
  const live = useMemo(() => sceneState(devices, ws.sensors, objects), [devices, ws.sensors, objects]);
  useEffect(() => { scene.current?.setDoors(live.openDoors); scene.current?.setRisk(live.risk); }, [live, gen]);

  if (!room) return null;
  if (failed) return <div className="faint small">3D preview unavailable (WebGL disabled).</div>;
  return <div className="mini-scene preview" ref={host} style={{ height }} />;
}
