/**
 * Workshop: free practice, no stakes.
 *
 * A *practice surface*, deliberately not a scored drill. Nothing here writes a
 * mastery star, a personal best or a streak day — the scope fence in the round
 * plan is load-bearing rather than cautious. `cellId` is a strict three-part
 * `drillId:tonic:hand` and `core/stats/keyProgress.parseCellCoordinates` returns
 * `null` on anything else, so a Workshop drill id would lose data silently in the
 * stats layer; and writing cells would corrupt the rolling mean the SRS scheduler
 * ranks on. The player gets a room to loop in, and the progression system is not
 * told about it. `useWorkshopSession` is where that is enforced, and its tests
 * prove it by running real attempts and reading the profile back.
 *
 * The screen has two states, not two screens: a shelf of rooms, and an open room.
 * Opening one swaps the body rather than navigating, because the whole proposition
 * is that changing what you are practising costs nothing.
 *
 * Feel rules observed here specifically:
 *
 *  - **No ceremony between passes.** A finished pass does not mount a results
 *    card. The tempo suggestion updates in place and "Run it again" restarts
 *    without passing through the idle overlay.
 *  - **The lane is the lane.** `NoteLane` is A3's component, used unchanged: it
 *    is canvas driven by `requestAnimationFrame` reading the attempt clock, and
 *    nothing here lifts a per-frame value into React state.
 *  - **Letter names and chord symbols only.** No staff notation, here or in any
 *    tooltip.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { clampToPiano } from '../../core/theory/pitch';
import { keyContext } from '../../core/theory/scale';
import type { TimingGrade } from '../../core/scoring/scoring';
import {
  NUDGE_DOWN_COMPOSITE,
  NUDGE_UP_COMPOSITE,
  WORKSHOP_MAX_BPM,
  WORKSHOP_MIN_BPM,
  meanComposite,
} from '../../core/workshop/loop';
import { useWorkshopSession } from '../../game/useWorkshopSession';
import { getServices } from '../../game/services';
import {
  ROOM_KINDS,
  roomKindLabel,
  roomsForKey,
  suggestedRooms,
  type RoomKind,
  type WorkshopRoom,
} from '../../data/workshop';
import { Keyboard } from '../components/Keyboard';
import { NoteLane } from '../components/NoteLane';
import { ComboCounter, CountOff, EvennessRibbon } from '../components/Hud';
import { MidiControls } from '../components/MidiPanel';
import '../theme/workshop.css';

export interface WorkshopProps {
  readonly onBack: () => void;
}

/**
 * Accent token per room kind.
 *
 * Tokens, never hex. A room card's leading hairline is the only place kind is
 * encoded as colour, and it is backed by the kind label in text so the
 * distinction never depends on colour alone.
 */
const KIND_ACCENT: Readonly<Record<RoomKind, string>> = {
  scale: 'var(--workshop-loop)',
  chords: 'var(--workshop-accent)',
  progression: 'var(--neon-magenta)',
  timing: 'var(--workshop-nudge)',
};

export function Workshop({ onBack }: WorkshopProps): React.JSX.Element {
  const [openRoomId, setOpenRoomId] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<RoomKind | null>(null);

  if (openRoomId === null) {
    return (
      <RoomShelf
        kindFilter={kindFilter}
        onFilter={setKindFilter}
        onOpen={setOpenRoomId}
        onBack={onBack}
      />
    );
  }

  return (
    <OpenRoom
      roomId={openRoomId}
      onClose={() => {
        setOpenRoomId(null);
      }}
      onBack={onBack}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* The shelf                                                                  */
/* -------------------------------------------------------------------------- */

interface RoomShelfProps {
  readonly kindFilter: RoomKind | null;
  readonly onFilter: (kind: RoomKind | null) => void;
  readonly onOpen: (roomId: string) => void;
  readonly onBack: () => void;
}

function RoomShelf({ kindFilter, onFilter, onOpen, onBack }: RoomShelfProps): React.JSX.Element {
  /*
   * The shelf: a seeded handful of suggestions, then everything in C.
   *
   * Seeded rather than random so the shelf is stable while the player is looking
   * at it — a room list that reshuffles on every render is not a room list. The
   * seed is fixed rather than derived from the day because this shelf is a
   * *catalogue*, not a daily offer; nothing here expires.
   */
  const rooms = useMemo(() => {
    const suggested = suggestedRooms({ seed: 'workshop-shelf', count: 4 });
    const seen = new Set(suggested.map((r) => r.id));
    const rest = roomsForKey(0).filter((r) => !seen.has(r.id));
    return [...suggested, ...rest];
  }, []);

  const shown = useMemo(
    () => (kindFilter === null ? rooms : rooms.filter((r) => r.kind === kindFilter)),
    [rooms, kindFilter]
  );

  return (
    <div className="screen workshop-screen">
      <header className="workshop-header">
        <div className="workshop-title-block">
          <button type="button" className="ghost-button" onClick={onBack}>
            ← Back
          </button>
          <div className="workshop-eyebrow">Practice room</div>
          <h1>Workshop</h1>
        </div>
        <span className="workshop-stakes">Nothing at stake</span>
      </header>

      <p className="dim">
        A room to loop in. Pick a shape, play it as many times as you like, nudge the tempo when it
        starts to feel easy. Nothing here touches your streak — this is practice, and it is meant to
        be repeated.
      </p>

      <div className="workshop-filters" role="group" aria-label="Filter rooms by kind">
        <button
          type="button"
          className="workshop-chip"
          aria-pressed={kindFilter === null}
          onClick={() => {
            onFilter(null);
          }}
        >
          All
        </button>
        {ROOM_KINDS.map((kind) => (
          <button
            key={kind}
            type="button"
            className="workshop-chip"
            aria-pressed={kindFilter === kind}
            onClick={() => {
              onFilter(kind);
            }}
          >
            {roomKindLabel(kind)}
          </button>
        ))}
      </div>

      <div className="workshop-shelf">
        {shown.map((room) => (
          <RoomCard
            key={room.id}
            room={room}
            onOpen={() => {
              onOpen(room.id);
            }}
          />
        ))}
      </div>
    </div>
  );
}

interface RoomCardProps {
  readonly room: WorkshopRoom;
  readonly onOpen: () => void;
}

function RoomCard({ room, onOpen }: RoomCardProps): React.JSX.Element {
  return (
    <button
      type="button"
      className="workshop-room-card"
      style={{ ['--room-accent' as string]: KIND_ACCENT[room.kind] }}
      onClick={onOpen}
    >
      <span className="room-kind">{roomKindLabel(room.kind)}</span>
      <span className="room-name">{room.name}</span>
      <span className="room-summary">{room.summary}</span>
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* The open room                                                              */
/* -------------------------------------------------------------------------- */

interface OpenRoomProps {
  readonly roomId: string;
  readonly onClose: () => void;
  readonly onBack: () => void;
}

function OpenRoom({ roomId, onClose, onBack }: OpenRoomProps): React.JSX.Element {
  const session = useWorkshopSession(roomId);
  const services = getServices();

  // The computer keyboard is the primary input on the development Mac, so it is
  // attached for the whole room rather than only while a pass is running.
  useEffect(() => {
    services.keyboard.attach();
    return () => {
      services.keyboard.detach();
    };
  }, [services]);

  if (session === null) {
    return (
      <div className="screen workshop-screen">
        <header className="workshop-header">
          <div className="workshop-title-block">
            <button type="button" className="ghost-button" onClick={onClose}>
              ← Back
            </button>
            <h1>Workshop</h1>
          </div>
        </header>
        <p className="workshop-empty">That room is not in the building. Pick another one.</p>
      </div>
    );
  }

  return <RoomBody session={session} onClose={onClose} onBack={onBack} />;
}

interface RoomBodyProps {
  readonly session: NonNullable<ReturnType<typeof useWorkshopSession>>;
  readonly onClose: () => void;
  readonly onBack: () => void;
}

function RoomBody({ session, onClose }: RoomBodyProps): React.JSX.Element {
  const { room, drill, loop, nudge } = session;
  const services = getServices();

  const isRunning = drill.phase === 'playing' || drill.phase === 'countOff';

  // Crop the lane and diagram to the room's range plus a margin, so blocks stay
  // wide enough to read.
  const range = useMemo(() => {
    const notes = drill.timeline.notes.map((n) => n.note);
    const low = notes.length > 0 ? Math.min(...notes) : 60;
    const high = notes.length > 0 ? Math.max(...notes) : 72;
    return { from: clampToPiano(low - 4), to: clampToPiano(high + 4) };
  }, [drill.timeline]);

  // Timeline index -> resolved grade, for colouring struck blocks in the lane.
  const resolved = useMemo(() => {
    const map = new Map<number, TimingGrade>();
    for (const hit of drill.recentHits) map.set(hit.noteIndex, hit.timing);
    return map;
  }, [drill.recentHits]);

  const roomNotes = useMemo(() => drill.timeline.notes.map((n) => n.note), [drill.timeline]);

  const key = keyContext(room.tonic, 'major');
  const mean = meanComposite(loop);

  const begin = session.begin;
  const again = session.again;

  const runAgain = useCallback(() => {
    void again();
  }, [again]);

  const start = useCallback(() => {
    void begin();
  }, [begin]);

  return (
    <div className="screen workshop-screen">
      <header className="workshop-header">
        <div className="workshop-title-block">
          <button type="button" className="ghost-button" onClick={onClose}>
            ← All rooms
          </button>
          <div className="workshop-eyebrow">{roomKindLabel(room.kind)}</div>
          <h1>{room.name}</h1>
          <div className="dim">{room.summary}</div>
        </div>
        <div className="drill-header-right">
          <span className="workshop-stakes">No star, no streak</span>
          <MidiControls />
        </div>
      </header>

      <div className="workshop-stage">
        <aside className="workshop-panel">
          <section className="workshop-tempo" aria-label="Tempo">
            <div className="tempo-readout">
              <span className="tempo-value">{session.bpm}</span>
              <span className="tempo-unit">bpm</span>
            </div>
            <div className="tempo-controls">
              <button
                type="button"
                className="tempo-step"
                aria-label="Slower"
                disabled={session.bpm <= WORKSHOP_MIN_BPM}
                onClick={() => {
                  session.nudgeTempo('down');
                }}
              >
                −
              </button>
              <input
                className="tempo-slider"
                type="range"
                min={WORKSHOP_MIN_BPM}
                max={WORKSHOP_MAX_BPM}
                step={5}
                value={session.bpm}
                aria-label="Tempo in beats per minute"
                onChange={(event) => {
                  session.setBpm(Number(event.target.value));
                }}
              />
              <button
                type="button"
                className="tempo-step"
                aria-label="Faster"
                disabled={session.bpm >= WORKSHOP_MAX_BPM}
                onClick={() => {
                  session.nudgeTempo('up');
                }}
              >
                +
              </button>
            </div>
          </section>

          {/* The coaching line. Always present, always naming a concrete tempo,
              never phrased as failure — the copy fence is asserted in the loop's
              own tests. */}
          <section className="workshop-nudge" aria-label="Coaching">
            <div className="nudge-label">Next</div>
            <p className="nudge-message">{nudge.message}</p>
            {nudge.targetBpm !== null && (
              <button
                type="button"
                onClick={() => {
                  session.nudgeTempo(nudge.direction);
                }}
              >
                Take it to {nudge.targetBpm}
              </button>
            )}
          </section>

          <section className="workshop-passes" aria-label="Passes this session">
            <div className="passes-figures">
              <div className="passes-figure">
                <span className="figure-value">{loop.passes}</span>
                <span className="figure-label">{loop.passes === 1 ? 'pass' : 'passes'}</span>
              </div>
              <div className="passes-figure">
                <span className="figure-value">{mean === null ? '—' : mean.toFixed(0)}</span>
                <span className="figure-label">average</span>
              </div>
              <div className="passes-figure">
                <span className="figure-value">
                  {loop.bestComposite === null ? '—' : loop.bestComposite.toFixed(0)}
                </span>
                <span className="figure-label">best</span>
              </div>
            </div>

            {loop.composites.length > 0 && (
              <div className="passes-strip" aria-label="Recent passes">
                {loop.composites.map((composite, index) => (
                  <div
                    // Index is a legitimate key here: the strip is an ordered
                    // history where position *is* identity, and composites repeat.
                    key={index}
                    className={`pass-bar ${
                      composite >= NUDGE_UP_COMPOSITE
                        ? 'pass-clean'
                        : composite < NUDGE_DOWN_COMPOSITE
                          ? 'pass-shaky'
                          : ''
                    }`}
                    // scaleY rather than height: a new pass costs no layout.
                    style={{ transform: `scaleY(${Math.max(0.04, composite / 100)})` }}
                  />
                ))}
              </div>
            )}
          </section>

          <ComboCounter combo={drill.live.combo} maxCombo={drill.live.maxCombo} />
        </aside>

        <div className="workshop-lane-column">
          {/* Chord symbols and letter names. Never notation. */}
          <div className="workshop-prompts" aria-label="What to play">
            {room.prompts.map((prompt, index) => (
              <span key={`${prompt}-${index}`} className="workshop-prompt">
                {prompt}
              </span>
            ))}
          </div>

          <div className="workshop-lane-frame">
            <NoteLane
              timeline={drill.timeline}
              elapsedMs={drill.elapsedMs}
              resolved={resolved}
              fromNote={range.from}
              toNote={range.to}
              active={isRunning}
            />

            {drill.phase === 'countOff' && (
              <CountOff beat={drill.countOffBeat} totalBeats={drill.timeline.spec.countOffBeats} />
            )}

            {drill.phase === 'idle' && (
              <div className="workshop-overlay">
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="overlay-inner"
                >
                  <h2>{room.name}</h2>
                  <p className="dim">
                    Two beats of count-off, then round you go. Loop it as many times as you like —
                    nothing here is being recorded against you.
                  </p>
                  <button type="button" className="primary" onClick={start}>
                    Start
                  </button>
                </motion.div>
              </div>
            )}

            {/*
              A finished pass gets no results card. That absence is the feature:
              a card between every pass is exactly the ceremony a training room
              exists to remove, so the room reports the pass in the panel and
              offers the one thing the player wants next.
            */}
            {drill.phase === 'results' && (
              <div className="workshop-overlay">
                <motion.div
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ duration: 0.12 }}
                  className="overlay-inner"
                >
                  <p className="nudge-message">{nudge.message}</p>
                  <div className="button-row">
                    <button type="button" className="primary" onClick={runAgain}>
                      Run it again
                    </button>
                    <button type="button" onClick={onClose}>
                      Another room
                    </button>
                  </div>
                </motion.div>
              </div>
            )}
          </div>

          <Keyboard
            fromNote={range.from}
            toNote={range.to}
            heldNotes={drill.heldNotes}
            scaleNotes={roomNotes}
            spelling={key.spelling}
            showLabels
            height={92}
            onPress={(note) => {
              services.keyboard.pressNote(note);
            }}
            onRelease={(note) => {
              services.keyboard.releaseNoteFromMouse(note);
            }}
          />

          <EvennessRibbon velocities={drill.live.velocities} />

          <div className="workshop-transport">
            {drill.phase === 'playing' && (
              <button type="button" onClick={session.stop}>
                Stop
              </button>
            )}
            {(drill.phase === 'results' || drill.phase === 'paused') && (
              <button type="button" onClick={runAgain}>
                Run it again
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
