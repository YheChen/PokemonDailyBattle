import { expect, type Locator, type Page } from '@playwright/test';

/** What the battle is waiting for: a command from the action menu, a replacement Pokémon, or nothing (it ended). */
export type BattleState = 'command' | 'switch' | 'ended';

const WHAT_WILL = /What will (.+) do\?/;

/**
 * Drives the battle screen through its accessible UI. Every helper works for any team and seed: it picks the
 * first usable move, the first healthy Pokémon, and answers forced switches (faints, U-turn, …) the same way.
 */
export class Battle {
  readonly screen: Locator;
  readonly dialogue: Locator;
  readonly actionMenu: Locator;
  readonly moveMenu: Locator;
  readonly partyMenu: Locator;
  readonly turn: Locator;
  readonly playerHpBox: Locator;
  readonly result: Locator;
  /** Only rendered while the player must send in a replacement. */
  private readonly forcedSwitchForfeit: Locator;

  constructor(readonly page: Page) {
    this.screen = page.locator('.battle-screen');
    this.dialogue = page.getByTestId('bottom-screen').locator('.dlg');
    this.actionMenu = page.getByRole('menu', { name: 'Battle actions' });
    this.moveMenu = page.getByRole('menu', { name: 'Moves' });
    this.partyMenu = page.getByRole('menu', { name: /^(Party|Choose a Pokémon to revive)$/ });
    this.turn = page.getByLabel(/^Turn \d+$/);
    this.playerHpBox = page.getByTestId('hpbox-p1');
    this.result = page.getByRole('dialog', { name: 'Battle result' });
    this.forcedSwitchForfeit = page.getByRole('button', { name: 'Forfeit the battle', exact: true });
  }

  /** Waits until the battle needs the player or is over. */
  async state(): Promise<BattleState> {
    await expect(this.actionMenu.or(this.forcedSwitchForfeit).or(this.result).first()).toBeVisible();
    if (await this.result.isVisible()) return 'ended';
    if (await this.forcedSwitchForfeit.isVisible()) return 'switch';
    return 'command';
  }

  /** Waits for "What will X do?" with the action menu open and returns X. */
  async waitForCommand(): Promise<string> {
    await expect(this.actionMenu).toBeVisible();
    await expect(this.dialogue).toHaveText(WHAT_WILL);
    return WHAT_WILL.exec(await this.dialogue.innerText())![1];
  }

  async turnNumber(): Promise<number> {
    await expect(this.turn).toBeVisible();
    const label = (await this.turn.getAttribute('aria-label')) ?? '';
    return Number(/\d+/.exec(label)?.[0]);
  }

  /**
   * FIGHT, then the first move that can be used (Struggle when none can). Returns the move and the PP it had
   * (`null` for Struggle).
   */
  async useFirstMove(): Promise<{ name: string; pp: number | null }> {
    await this.actionMenu.getByRole('menuitem', { name: 'Fight', exact: true }).click();
    const move = this.moveMenu.getByRole('menuitem', { disabled: false }).first();
    const struggle = this.page.getByRole('button', { name: /^Struggle/ });
    await expect(move.or(struggle).first()).toBeVisible();
    if (!(await move.isVisible())) {
      await struggle.click();
      return { name: 'Struggle', pp: null };
    }
    const label = (await move.getAttribute('aria-label')) ?? '';
    await move.click();
    return { name: label.split(',')[0], pp: ppFromMoveLabel(label) };
  }

  /**
   * POKÉMON, then the first healthy benched Pokémon, then Yes. Returns its name and party slot (`>p1 switch
   * <slot + 1>`). When the active Pokémon cannot leave (locked into Outrage, charging a move, trapped, …) it fights
   * on until it can.
   */
  async switchToFirstHealthy(): Promise<{ name: string; slot: number }> {
    let refusal = '';
    for (let attempt = 0; attempt < 4; attempt++) {
      const turn = await this.turnNumber();
      await this.actionMenu.getByRole('menuitem', { name: 'Pokémon', exact: true }).click();
      const rows = this.partyMenu.getByRole('menuitem');
      await expect(rows.first()).toBeVisible();
      // The party lists the whole team in the engine's order; the active Pokémon and fainted ones are aria-disabled.
      const slot = await rows.evaluateAll((items) => items.findIndex((item) => item.getAttribute('aria-disabled') !== 'true'));
      if (slot < 0) throw new Error('No benched Pokémon can switch in.');
      const name = nameFromPartyLabel(await rows.nth(slot).getAttribute('aria-label'));
      await rows.nth(slot).click();
      const confirm = this.page.getByRole('group', { name: 'Confirm switch' });
      const trapped = this.partyMenu.getByText("Can't escape!");
      await expect(confirm.or(trapped).first()).toBeVisible();
      if (await confirm.isVisible()) {
        await expect(confirm).toContainText(`Switch in ${name}?`);
        await confirm.getByRole('button', { name: 'Yes', exact: true }).click();
        // A switch ends the turn. Against a trap the menu did not show (Arena Trap, Shadow Tag, Magnet Pull) the
        // engine refuses it: the action menu comes back on the same turn, with the reason in the dialogue.
        if ((await this.state()) !== 'command' || (await this.turnNumber()) > turn) return { name, slot };
        refusal = await this.dialogue.innerText();
      } else {
        await this.partyMenu.getByRole('button', { name: 'Back', exact: true }).click();
      }
      await this.useFirstMove();
      await this.settle();
    }
    throw new Error(`The active Pokémon could not switch out after four turns${refusal ? ` ("${refusal}")` : ''}.`);
  }

  /** Sends in the first Pokémon the forced switch allows. Returns its name. */
  async sendReplacement(): Promise<string> {
    const row = this.partyMenu.getByRole('menuitem', { disabled: false }).first();
    const name = nameFromPartyLabel(await row.getAttribute('aria-label'));
    await row.click();
    await this.page.getByRole('group', { name: /^Confirm (switch|revive)$/ }).getByRole('button', { name: 'Yes', exact: true }).click();
    return name;
  }

  /**
   * After a command: sends in replacements until the player can act again and returns their names. A battle
   * that ends instead fails the test (six against six cannot end within the few turns these tests play).
   */
  async settle(): Promise<string[]> {
    const sent: string[] = [];
    for (let i = 0; i < 8; i++) {
      const state = await this.state();
      if (state === 'command') return sent;
      if (state === 'ended') throw new Error('The battle ended while the test still expected to play.');
      sent.push(await this.sendReplacement());
    }
    throw new Error('The battle kept asking for replacements.');
  }

  /** PP left for `move` in the FIGHT menu (closes the menu again). */
  async ppOf(move: string): Promise<number> {
    await this.actionMenu.getByRole('menuitem', { name: 'Fight', exact: true }).click();
    const item = this.moveMenu.getByRole('menuitem', { name: new RegExp(`^${escapeRegExp(move)},`) });
    // Not listed while the Pokémon must recharge (Hyper Beam): fail here rather than wait out the test timeout.
    await expect(item, `the FIGHT menu should list ${move}`).toBeVisible();
    const label = await item.getAttribute('aria-label');
    await this.page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(this.actionMenu).toBeVisible();
    return ppFromMoveLabel(label ?? '');
  }

  /** FORFEIT and confirm. Leaves the result overlay open. */
  async forfeit(): Promise<void> {
    await this.actionMenu.getByRole('menuitem', { name: 'Forfeit', exact: true }).click();
    const confirm = this.page.getByRole('dialog', { name: 'Forfeit the battle?' });
    await confirm.getByRole('button', { name: 'Forfeit', exact: true }).click();
    await expect(this.result).toBeVisible();
  }

  /** Clicks through the trainer's closing lines on the result overlay, then Continue. */
  async continueFromResult(): Promise<void> {
    const proceed = this.result.getByRole('button', { name: 'Continue', exact: true });
    for (let line = 0; line < 12 && !(await proceed.isVisible()); line++) {
      await this.result.getByRole('button').first().click();
    }
    await proceed.click();
    await expect(this.result).toBeHidden();
  }
}

/** The player's choices (`>p1 move 2`, `>p1 switch 3`, …) in the refresh-resume save under `saveKey`. */
export async function savedChoices(page: Page, saveKey: string): Promise<string[]> {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(`pc:battle:${key}`);
    const log: unknown = raw ? JSON.parse(raw)?.serialized?.inputLog : null;
    return Array.isArray(log) ? log.filter((line): line is string => typeof line === 'string' && line.startsWith('>p1 ')) : [];
  }, saveKey);
}

/** What the engine started the battle saved under `saveKey` with (`>start {"formatid":…,"seed":…}` in its input log). */
export async function savedStartOptions(page: Page, saveKey: string): Promise<{ formatid?: string } | null> {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(`pc:battle:${key}`);
    const log: unknown = raw ? JSON.parse(raw)?.serialized?.inputLog : null;
    const start = Array.isArray(log) ? log.find((line) => typeof line === 'string' && line.startsWith('>start ')) : undefined;
    return typeof start === 'string' ? JSON.parse(start.slice('>start '.length)) : null;
  }, saveKey);
}

/** "Iron Head, Steel, 23 of 24 PP" → 23. */
function ppFromMoveLabel(label: string): number {
  const pp = /(\d+) of \d+ PP/.exec(label)?.[1];
  if (pp === undefined) throw new Error(`Unexpected move label: ${label}`);
  return Number(pp);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** "Garchomp, level 100, 357 of 357 HP, active" → "Garchomp". */
function nameFromPartyLabel(label: string | null): string {
  const name = label?.split(',')[0]?.trim();
  if (!name) throw new Error(`Unexpected party row label: ${label}`);
  return name;
}
