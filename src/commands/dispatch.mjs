/**
 * Hand each incoming interaction to whatever answers it.
 *
 * Lives apart from bot.mjs, which logs in as soon as it is loaded, so that this
 * can be exercised without a connection to Discord.
 */
import { MessageFlags } from 'discord.js';
import { routeComponent, routeModal } from './index.mjs';

/**
 * @param commands  Map of command name to { run, autocomplete }
 * @param ctx       what handlers are given alongside the interaction
 * @param onError   told about anything a handler throws
 */
export function createDispatcher({ commands, ctx, onError = console.error }) {
  return async function dispatch(interaction) {
    try {
      if (interaction.isAutocomplete()) {
        await commands.get(interaction.commandName)?.autocomplete?.(interaction);
        return;
      }
      if (interaction.isChatInputCommand()) {
        await commands.get(interaction.commandName)?.run(interaction);
        return;
      }
      if (interaction.isModalSubmit()) {
        await routeModal(interaction, ctx);
        return;
      }
      // Every kind of component, not just buttons and text menus: the settings
      // panel uses Discord's own channel and role pickers, which arrive as
      // their own interaction types and were being dropped on the floor.
      if (interaction.isMessageComponent()) {
        await routeComponent(interaction, ctx);
      }
    } catch (err) {
      const label = interaction.commandName ?? interaction.customId ?? 'interaction';
      onError(`${label} failed:`, err);
      if (interaction.isAutocomplete?.()) return;
      const msg = { content: 'That hit an error. Check the bot logs.', flags: MessageFlags.Ephemeral };
      if (interaction.deferred || interaction.replied) await interaction.followUp(msg).catch(() => {});
      else await interaction.reply?.(msg).catch(() => {});
    }
  };
}
