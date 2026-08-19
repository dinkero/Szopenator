/**
 * Skill tree screen.
 *
 * Six branches, each a column of nodes gated on mastery stars. Three things this
 * screen must get right:
 *
 *  1. **Every locked node states its requirement.** The requirement line is
 *     always rendered, never hidden behind a hover — a locked node with no stated
 *     requirement is just a wall, and a wall you have to hover to understand is
 *     worse.
 *  2. **Nodes whose drill does not exist say so.** Only Scale Runner is built.
 *     Those nodes carry a "coming later" tag and no start button, because a
 *     button that looks live and does nothing is a worse lie than a grey box.
 *  3. **The one playable thing is one tap away.** Where a node is open and
 *     backed by a real drill, it starts the drill that serves it.
 *
 * Newly earned unlocks are persisted from an effect rather than during render:
 * the store write is a side effect, and React may discard a render.
 */

import { useEffect, useMemo } from 'react';
import { motion } from 'framer-motion';
import { newlyUnlockedNodeIds } from '../../core/progression/skillTree';
import type { SkillNodeStatus, SkillTreeNode } from '../../core/progression/skillTree';
import { withUnlockedNodes } from '../../core/profile/profile';
import {
  SKILL_BRANCHES,
  SKILL_TREE,
  masteryEntries,
  nodesInBranch,
  skillTreeView,
  unlockedKeys,
} from '../../data/skillTree';
import {
  BLUES_SCALE_ID,
  SCALE_RUNNER_ID,
  instanceFromChunk,
  makeInstance,
  suggestedBpm,
  type DrillInstance,
} from '../../data/drills';
import { chunkInstancesFor, suggestedChunkBpm } from '../../data/chunkDrills';
import { TEMPO_LADDER } from '../../core/exercise/timeline';
import { emptyCell, type MasteryCell } from '../../core/progression/mastery';
import { cellId } from '../../core/progression/mastery';
import { useProfileStore } from '../../game/profileStore';
import { getServices } from '../../game/services';
import type { PitchClass } from '../../core/theory/pitch';

export interface SkillTreeScreenProps {
  readonly onBack: () => void;
  readonly onStartDrill: (instance: DrillInstance) => void;
  readonly onOpenMasteryGrid: () => void;
}

export function SkillTreeScreen({
  onBack,
  onStartDrill,
  onOpenMasteryGrid,
}: SkillTreeScreenProps): React.JSX.Element {
  const profile = useProfileStore((s) => s.profile);
  const update = useProfileStore((s) => s.update);
  const sfxEnabled = useProfileStore((s) => s.profile.settings.sfxEnabled);

  const cells = useMemo(() => Object.values(profile.cells), [profile.cells]);

  const view = useMemo(
    () => skillTreeView(cells, profile.unlockedNodeIds),
    [cells, profile.unlockedNodeIds]
  );

  /*
   * Persist anything the grid has newly justified, and say so out loud.
   *
   * Effect, not render: writing to the store during render would publish state
   * from a render React is free to throw away.
   *
   * The sound is safe to fire from here precisely because `newlyUnlockedNodeIds`
   * returns the *delta* against what is already persisted. The write that follows
   * makes the next evaluation return an empty list, so a node announces itself
   * exactly once however many times this screen re-renders or is revisited — the
   * same reason the delta exists rather than the whole set.
   *
   * `Sfx` gates itself on `AudioEngine.isStarted()`, so on a fresh launch where
   * the player has opened the tree before touching a drill this is silently a
   * no-op rather than an attempt to create an AudioContext outside a gesture.
   * `sfxEnabled` is applied here because this screen, unlike the drill, has no
   * `start()` to have set it.
   */
  useEffect(() => {
    const fresh = newlyUnlockedNodeIds(SKILL_TREE, {
      mastery: masteryEntries(cells),
      unlockedNodeIds: profile.unlockedNodeIds,
    });
    if (fresh.length === 0) return;

    update((current) => withUnlockedNodes(current, fresh));

    const { sfx } = getServices();
    sfx.setEnabled(sfxEnabled);
    // One sound for the batch, not one per node: opening the starter-keys node
    // can cascade into several at once, and a burst of overlapping fanfares reads
    // as a glitch rather than as a reward.
    sfx.unlock();
  }, [cells, profile.unlockedNodeIds, update, sfxEnabled]);

  const openKeys = useMemo(() => unlockedKeys(profile.unlockedNodeIds), [profile.unlockedNodeIds]);

  return (
    <div className="screen skill-tree-screen">
      <header className="settings-header">
        <button type="button" className="ghost-button" onClick={onBack}>
          ← Back
        </button>
        <h1>Skill tree</h1>
        <div className="tree-header-right">
          <span className="dim mono">
            {view.summary.unlocked} of {view.summary.total} open
          </span>
          <button type="button" onClick={onOpenMasteryGrid}>
            Mastery grid
          </button>
        </div>
      </header>

      <p className="dim tree-intro">
        Nodes open on mastery stars, not on XP — levelling up measures how much you have played,
        this measures what you can play. {openKeys.length} of 12 keys are in your rotation.
      </p>

      <div className="tree-branches">
        {SKILL_BRANCHES.map((branch, branchIndex) => (
          <section className="tree-branch panel" key={branch.id}>
            <header className="tree-branch-header">
              <h2>{branch.name}</h2>
              <span className="tree-branch-source dim mono">{branch.source}</span>
            </header>
            <p className="dim tree-branch-summary">{branch.summary}</p>

            <div className="tree-nodes">
              {nodesInBranch(branch.id).map((node, index) => {
                const status = view.byId.get(node.id);
                if (status === undefined) return null;

                return (
                  <NodeCard
                    key={node.id}
                    node={node}
                    status={status}
                    delay={branchIndex * 0.03 + index * 0.02}
                    onStart={() => {
                      onStartDrill(instanceForNode(node, profile.cells, openKeys));
                    }}
                  />
                );
              })}
            </div>
          </section>
        ))}
      </div>

      <p className="dim tree-footnote">
        Harmony, Blues, Songcraft and Ear are on the map because they are next, not because they are
        ready. Their drills arrive in a later build — Scale Runner earns its polish first.
      </p>
    </div>
  );
}

interface NodeCardProps {
  readonly node: SkillTreeNode;
  readonly status: SkillNodeStatus;
  readonly delay: number;
  readonly onStart: () => void;
}

/**
 * One node.
 *
 * The requirement list is always shown, in full, for every state. Showing a met
 * requirement as met is not clutter: it is the difference between "two of these
 * three things are done" and an opaque padlock.
 */
function NodeCard({ node, status, delay, onStart }: NodeCardProps): React.JSX.Element {
  const comingLater = node.availability === 'comingLater';

  return (
    <motion.div
      className={`tree-node tree-node-${status.state}${comingLater ? ' tree-node-later' : ''}`}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay, duration: 0.2 }}
    >
      <header className="tree-node-header">
        <span className="tree-node-name">{node.name}</span>
        <span className={`tree-node-state state-${status.state}`}>
          {status.state === 'unlocked' ? 'open' : status.state}
        </span>
      </header>

      <p className="tree-node-summary dim">{node.summary}</p>

      {status.requirements.length > 0 && (
        <ul className="tree-requirements">
          {status.requirements.map((requirement, index) => (
            <li key={index} className={requirement.met ? 'requirement-met' : 'requirement-unmet'}>
              <span className="requirement-mark" aria-hidden="true">
                {requirement.met ? '◆' : '◇'}
              </span>
              <span>{requirement.text}</span>
            </li>
          ))}
        </ul>
      )}

      {status.state !== 'unlocked' && (
        // The single line that answers "what do I need to do to open this".
        <p className="tree-node-gate">{status.requirementSummary}</p>
      )}

      <footer className="tree-node-footer">
        {comingLater ? (
          <span className="tree-tag tag-later">Coming later</span>
        ) : status.startable ? (
          // Available nodes get the button too: playing them is how their stars
          // are earned, so offering the drill only after they open would be
          // exactly backwards.
          <button
            type="button"
            className={`tree-start${status.state === 'available' ? ' primary' : ''}`}
            onClick={onStart}
          >
            {status.state === 'available' ? 'Practise this' : 'Run it again'}
          </button>
        ) : (
          <span className="tree-tag tag-locked">Locked</span>
        )}
      </footer>
    </motion.div>
  );
}

/**
 * The drill instance that best serves a node.
 *
 * Picks the weakest cell among the keys the node is actually about, so tapping a
 * node lands on the work that would advance it rather than on whatever key
 * happens to be first. Tempo comes from `suggestedBpm`, which keeps the attempt
 * at the edge of current ability instead of comfortably below it.
 */
function instanceForNode(
  node: SkillTreeNode,
  cells: Readonly<Record<string, MasteryCell>>,
  fallbackKeys: readonly PitchClass[]
): DrillInstance {
  const tonics = new Set<number>();
  for (const requirement of node.requirements) {
    if (requirement.kind === 'keys') {
      for (const tonic of requirement.tonics) tonics.add(tonic);
    }
  }

  const candidates = tonics.size > 0 ? [...tonics] : [...fallbackKeys];
  const keys = candidates.length > 0 ? candidates : [0];

  // The drill this node's own requirements are stated against. Read from the
  // requirement rather than assumed, so the blues node inspects blues cells: if
  // it looked at `scaleRunner` cells it would pick its target key from the
  // player's major-scale form and then start the drill that cannot fill them.
  const drillId = drillIdForNode(node);

  let best: { cell: MasteryCell; tonic: number; hand: 'right' | 'left' } | null = null;

  for (const tonic of keys) {
    for (const hand of ['right', 'left'] as const) {
      const id = cellId(drillId, tonic, hand);
      const cell = cells[id] ?? emptyCell(id);

      // Weakest first: fewest stars, then lowest rolling mean.
      if (best === null || rank(cell) < rank(best.cell)) {
        best = { cell, tonic, hand };
      }
    }
  }

  const target = best ?? {
    cell: emptyCell(cellId(drillId, 0, 'right')),
    tonic: 0,
    hand: 'right' as const,
  };

  /*
   * The chunk node drills the weakest key's crossing rather than its scale.
   *
   * Tempo comes from `suggestedChunkBpm`, which sits two rungs *below* the
   * player's best — the opposite of `suggestedBpm`'s edge-of-ability push, and
   * deliberately so: isolating a crossing is meant to happen below the speed at
   * which it falls apart, because drilling it at the breaking tempo just
   * rehearses the break.
   *
   * A key with no crossing in range yields no chunk, in which case this falls
   * through to the ordinary scale instance rather than starting an empty drill.
   */
  if (node.id === CHUNK_NODE_ID) {
    const [chunk] = chunkInstancesFor({
      tonic: target.tonic,
      hand: target.hand,
      bpm: suggestedChunkBpm(target.cell.bestBpm, TEMPO_LADDER),
      subdivision: 'quarter',
    });
    if (chunk !== undefined) return instanceFromChunk(chunk);
  }

  return makeInstance({
    tonic: target.tonic,
    hand: target.hand,
    bpm: suggestedBpm(target.cell),
    subdivision: 'quarter',
    drillId,
  });
}

/** The one node backed by the chunk drill rather than by Scale Runner. */
const CHUNK_NODE_ID = 'scales.chunkDrills';

/**
 * The drill a node's practice button should start.
 *
 * Taken from the node's own requirements, which name the drill their stars are
 * counted in. A node with no stated drill falls back to Scale Runner, which is
 * what the Foundation nodes mean: their requirements are empty because they are
 * open from the start, and the scale is the thing to practise there.
 */
function drillIdForNode(node: SkillTreeNode): string {
  for (const requirement of node.requirements) {
    if (requirement.drillId !== null) return requirement.drillId;
  }
  return node.id === BLUES_NODE_ID ? BLUES_SCALE_ID : SCALE_RUNNER_ID;
}

/** The node backed by the blues scale drill. */
const BLUES_NODE_ID = 'blues.bluesScale';

const TIER_RANK: Readonly<Record<MasteryCell['tier'], number>> = {
  none: 0,
  bronze: 1,
  silver: 2,
  gold: 3,
};

/** Lower is weaker, and therefore more worth practising. */
function rank(cell: MasteryCell): number {
  return TIER_RANK[cell.tier] * 1000 + cell.meanComposite;
}
