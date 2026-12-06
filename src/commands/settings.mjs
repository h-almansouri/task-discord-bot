/**
 * /settings — the panel: everything the tracker can be told, in one place.
 *
 * The other commands still work and share the same code underneath; this is
 * the front door for anyone who would rather look and click than remember
 * which command holds which setting.
 */
import { SlashCommandBuilder, MessageFlags } from 'discord.js';
import { openPanel } from '../panel/handlers.mjs';

export { PREFIX } from '../panel/ids.mjs';
export { handleComponent, handleModal } from '../panel/handlers.mjs';

export function settingsCommands(rulebook) {
  return [{
    data: new SlashCommandBuilder()
      .setName('settings')
      .setDescription('Open the settings panel — travelers, targets, storage and channels in one place'),
    async run(interaction) {
      if (!interaction.inGuild()) {
        await interaction.reply({ content: 'Use this in a server, not a DM.', flags: MessageFlags.Ephemeral });
        return;
      }
      await openPanel(interaction, { rulebook });
    },
  }];
}
