import { randomBytes } from "node:crypto";
import { BadRequestException, Inject, Injectable, Logger, NotFoundException } from "@nestjs/common";
import type { Response } from "express";
import { DsaService } from "../dsa/dsa.service.js";
import type { Group, GroupMessage, Turn } from "../generated/prisma/client.js";
import { BudgetExceededError } from "../ledger/budget-exceeded.error.js";
import { route } from "../matrix/route.js";
import { MACK_CONFIG, type MackConfig } from "../config/config.js";
import { PrismaService } from "../prisma/prisma.service.js";
import type { GroupInput } from "./bots.schemas.js";
import { type BackgroundTurn, ThreadsService } from "../threads/threads.service.js";
import { streamSse } from "./sse.js";

export type GroupRecord = Omit<Group, "members"> & { members: string[] };
export type GroupSummary = GroupRecord & { lastMessage: GroupMessage | null };

/** Keeps a single message from turning into an endless bot-to-bot exchange. */
const MAX_BOT_TURNS = 6;
const TRANSCRIPT_WINDOW = 40;
const USER = "user";

const toRecord = ({ members, ...group }: Group): GroupRecord => ({ ...group, members: members as string[] });

/** @names in order of appearance, kept only when they belong to the group. */
export function mentions(text: string, members: string[]): string[] {
  const found = [...text.matchAll(/@([a-z][a-z0-9-]{1,30})/g)].map((m) => m[1]);
  return [...new Set(found)].filter((n) => members.includes(n));
}

@Injectable()
export class GroupsService {
  private readonly logger = new Logger(GroupsService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly dsas: DsaService,
    private readonly threads: ThreadsService,
    @Inject(MACK_CONFIG) private readonly config: MackConfig,
  ) {
    threads.onFinished("group", (turn, outcome, recovered) => this.closeTurn(turn, outcome, recovered));
  }

  async list(): Promise<GroupSummary[]> {
    const groups = await this.prisma.group.findMany({
      orderBy: { createdAt: "asc" },
      include: { messages: { orderBy: { id: "desc" }, take: 1 } },
    });
    return groups.map(({ messages, ...g }) => ({ ...toRecord(g), lastMessage: messages[0] ?? null }));
  }

  async require(id: string): Promise<GroupRecord> {
    const group = await this.prisma.group.findUnique({ where: { id } });
    if (!group) throw new NotFoundException(`Grupo "${id}" no existe`);
    return toRecord(group);
  }

  async create(input: GroupInput): Promise<GroupRecord> {
    await this.assertMembers(input.members);
    const group = await this.prisma.group.create({
      data: { id: `g-${randomBytes(4).toString("hex")}`, name: input.name, members: [...new Set(input.members)] },
    });
    return toRecord(group);
  }

  async update(id: string, patch: Partial<GroupInput>): Promise<GroupRecord> {
    await this.require(id);
    if (patch.members) await this.assertMembers(patch.members);
    const group = await this.prisma.group.update({
      where: { id },
      data: { ...(patch.name && { name: patch.name }), ...(patch.members && { members: [...new Set(patch.members)] }) },
    });
    return toRecord(group);
  }

  async remove(id: string): Promise<void> {
    await this.require(id);
    await this.prisma.group.delete({ where: { id } });
  }

  messages(id: string, take = 300): Promise<GroupMessage[]> {
    return this.prisma.groupMessage.findMany({ where: { groupId: id }, orderBy: { id: "asc" }, take: -take });
  }

  /**
   * Posts Iván's message and lets the bots answer in turn: whoever Iván @mentions, else whoever Matrix
   * routes to, else the orchestrator. Bots that @mention another member hand the conversation on.
   * The work continues even if the browser disconnects; every message is persisted as it lands.
   */
  async post(id: string, content: string, res: Response): Promise<void> {
    const group = await this.require(id);
    await streamSse(res, async (send) => {
      send("message", await this.save(id, USER, content));
      const queue = await this.firstResponders(group, content);
      for (let turn = 0; turn < MAX_BOT_TURNS && queue.length; turn++) {
        const agent = queue.shift()!;
        send("typing", { agent });
        const reply = await this.ask(group, agent, turn);
        send("message", reply);
        if (!reply.error) queue.push(...mentions(reply.content, group.members).filter((n) => n !== agent && !queue.includes(n)));
      }
      send("done", {});
    });
  }

  private async firstResponders(group: GroupRecord, content: string): Promise<string[]> {
    const mentioned = mentions(content, group.members);
    if (mentioned.length) return mentioned;
    const agents = (await this.dsas.list()).filter((a) => group.members.includes(a.name));
    const routed = route(content, agents).agent;
    if (routed) return [routed];
    const orchestrator = this.config.hermes.orchestrator;
    return [group.members.includes(orchestrator) ? orchestrator : group.members[0]];
  }

  /** The bot answers in its own thread, so it remembers the group the next time Iván talks to it directly. */
  private async ask(group: GroupRecord, name: string, depth: number): Promise<GroupMessage> {
    const agent = await this.dsas.get(name);
    if (!agent) return this.save(group.id, name, `@${name} ya no existe. Quítalo del grupo.`, true);

    const others = group.members.filter((m) => m !== name).map((m) => `@${m}`);
    const body = [
      `Estás en el grupo "${group.name}" con Iván${others.length ? ` y ${others.join(", ")}` : ""}. Lo que escribas se publica en el grupo.`,
      "Contesta solo tu parte, breve y directa. Si otro bot debe seguir, menciónalo con @nombre y dile qué entrega; si no, no menciones a nadie.",
      `Mensajes nuevos desde tu última intervención:\n\n${await this.unseenBy(group.id, name)}`,
      `Te toca a ti, @${name}.`,
    ].join("\n\n");

    try {
      const turn = await this.threads.background(name, { kind: "group", id: group.id, label: `Grupo «${group.name}»` }, body, "group", {
        context: { groupId: group.id, depth },
      });
      return (turn.handled as GroupMessage | undefined) ?? this.save(group.id, name, "No pude publicar la respuesta.", true);
    } catch (err) {
      if (err instanceof BudgetExceededError) return this.save(group.id, name, `Llegué a mi presupuesto del mes (${err.message}).`, true);
      return this.save(group.id, name, `No pude responder: ${(err as Error).message}`, true);
    }
  }

  /**
   * Posts the bot's reply, live or after a restart. A resumed turn has no request driving the conversation any
   * more, so it hands on to the bots it mentioned itself, within the same turn limit as a live exchange.
   */
  private async closeTurn(turn: Turn, outcome: BackgroundTurn, recovered: boolean): Promise<GroupMessage | undefined> {
    const { groupId, depth } = turn.context as { groupId: string; depth: number };
    const group = await this.prisma.group.findUnique({ where: { id: groupId } });
    if (!group) return undefined;
    const message =
      outcome.status === "error"
        ? await this.save(groupId, turn.agent, `No pude responder: ${outcome.content}`, true)
        : await this.save(groupId, turn.agent, outcome.content.trim() || "(sin respuesta)");
    if (recovered && !message.error)
      this.handOn(toRecord(group), message, depth + 1).catch((err: Error) => this.logger.error(`Grupo «${group.name}»: no pude seguir la conversación: ${err.message}`));
    return message;
  }

  private async handOn(group: GroupRecord, from: GroupMessage, depth: number): Promise<void> {
    const queue = mentions(from.content, group.members).filter((n) => n !== from.author);
    for (let turn = depth; turn < MAX_BOT_TURNS && queue.length; turn++) {
      const agent = queue.shift()!;
      const reply = await this.ask(group, agent, turn);
      if (!reply.error) queue.push(...mentions(reply.content, group.members).filter((n) => n !== agent && !queue.includes(n)));
    }
  }

  /** Everything since the bot last spoke here; it already holds the earlier part of the group in its thread. */
  private async unseenBy(groupId: string, name: string): Promise<string> {
    const lastOwn = await this.prisma.groupMessage.findFirst({
      where: { groupId, author: name, error: false },
      orderBy: { id: "desc" },
      select: { id: true },
    });
    const recent = await this.prisma.groupMessage.findMany({
      where: { groupId, ...(lastOwn && { id: { gt: lastOwn.id } }) },
      orderBy: { id: "desc" },
      take: TRANSCRIPT_WINDOW,
    });
    return recent
      .reverse()
      .map((m) => `[${m.author === USER ? "Iván" : `@${m.author}`}]: ${m.content}`)
      .join("\n\n");
  }

  private save(groupId: string, author: string, content: string, error = false): Promise<GroupMessage> {
    return this.prisma.groupMessage.create({ data: { groupId, author, content, error } });
  }

  private async assertMembers(members: string[]): Promise<void> {
    const known = new Set((await this.dsas.list()).map((a) => a.name));
    const missing = members.filter((m) => !known.has(m));
    if (missing.length) throw new BadRequestException(`No existen: ${missing.join(", ")}`);
  }
}
