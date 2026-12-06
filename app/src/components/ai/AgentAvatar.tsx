// The agents' faces: bot-avatars' plush fabric bodies, in geometric shapes only. The collaborator
// is a circle in its blue. A seminar member's shape comes from its role — the Prover a square,
// like the ∎ that ends a proof; the Skeptic a triangle; the Formalizer a hexagon — and its colour
// from its place in the seminar, as its name's colour does. An agent hops while it works and
// only blinks and looks about while it waits; one that has finished holds still. People are
// never shown this way: they keep their initials.

import { BotAvatar, type BotAvatarType } from "bot-avatars";
import { useTheme } from "../../lib/theme";

/** The collaborator's body: editor's blue, as its proposals are. */
const COLLABORATOR = "#3f74d8";

/** Members' bodies by their order in the seminar, the plush versions of --member-1 … --member-4. */
const MEMBERS = ["#8f6cf2", "#1fb2c2", "#e2609a", "#e2b13c"];

const BY_ROLE: [RegExp, BotAvatarType][] = [
  [/prov/i, "square"],
  [/skept|critic|refer|review|doubt|check/i, "triangle"],
  [/formal|lean/i, "hexagon"],
  [/illustr|draw|graph|figure/i, "star"],
  [/edit|writ|expos|summar/i, "pill"],
];

/** Shapes for roles not named above, in the order members were convened. */
const IN_ORDER: BotAvatarType[] = ["square", "triangle", "hexagon", "pill", "star", "drop"];

export function memberShape(role: string, index: number): BotAvatarType {
  return BY_ROLE.find(([pattern]) => pattern.test(role))?.[1] ?? IN_ORDER[index % IN_ORDER.length];
}

export function memberColour(index: number): string {
  return MEMBERS[index % MEMBERS.length];
}

export type Agent = { kind: "collaborator" } | { kind: "member"; role: string; index: number };

/** The collaborator, as an agent to draw. */
export const COLLABORATOR_AGENT: Agent = { kind: "collaborator" };

export function AgentAvatar({
  agent,
  size = 24,
  working = false,
  still = false,
  asleep = false,
  playful = false,
  label,
}: {
  agent: Agent;
  size?: number;
  /** Hops and spins while true: the agent is at work. */
  working?: boolean;
  /** Holds on its frame: an agent that is done, or a reply already written. */
  still?: boolean;
  /** Dozes: there is no model to work with yet. */
  asleep?: boolean;
  /** Follows the pointer with its eyes and hops when clicked. Only where it stands alone, as
   *  in an empty conversation: beside a reply it is a sign of who wrote it, not a toy. */
  playful?: boolean;
  /** Read out instead of being hidden, where the agent's name isn't written beside it. */
  label?: string;
}) {
  const theme = useTheme();
  const type = agent.kind === "collaborator" ? "circle" : memberShape(agent.role, agent.index);
  const color = agent.kind === "collaborator" ? COLLABORATOR : memberColour(agent.index);
  return (
    <span className="agent-avatar" style={{ width: size, height: size }}>
      <BotAvatar
        type={type}
        shading="fabric"
        color={color}
        size={size}
        state={working ? "working" : asleep ? "sleeping" : "default"}
        paused={still && !working}
        theme={theme}
        jumpEvery={working ? 8 : 0}
        interactive={playful}
        aria-label={label}
        aria-hidden={label ? undefined : true}
      />
    </span>
  );
}
