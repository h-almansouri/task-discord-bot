import { ApplicationIntegrationType, InteractionContextType } from 'discord.js';
import { basicCommands } from './basic.mjs';
import { storageCommands, handleComponent as storageComponent, PREFIX as STORAGE_PREFIX } from './storage.mjs';
import {
  travelerCommands, handleComponent as travelerComponent,
  handleModal as travelerModal, PREFIX as TRAVELER_PREFIX,
} from './traveler.mjs';
import { configCommands } from './config.mjs';
import {
  settingsCommands, handleComponent as settingsComponent,
  handleModal as settingsModal, PREFIX as SETTINGS_PREFIX,
} from './settings.mjs';

export function buildCommands(rulebook) {
  const commands = [
    ...basicCommands(),
    ...storageCommands(),
    ...travelerCommands(rulebook),
    ...configCommands(rulebook),
    ...settingsCommands(rulebook),
  ];

  // Commands are registered globally, and a global command with nothing said
  // about where it runs is also offered in DMs with the bot and to anyone who
  // installs the app on their own account — places with no server behind them,
  // where /setup and /refresh have nothing to act on. Pinning it here rather
  // than per command means a new one can't forget.
  for (const { data } of commands) {
    data.setContexts(InteractionContextType.Guild);
    data.setIntegrationTypes(ApplicationIntegrationType.GuildInstall);
  }
  return commands;
}

/** Message components and modals, routed by the prefix in their custom id. */
const componentRoutes = new Map([
  [STORAGE_PREFIX, storageComponent],
  [TRAVELER_PREFIX, travelerComponent],
  [SETTINGS_PREFIX, settingsComponent],
]);

const modalRoutes = new Map([
  [TRAVELER_PREFIX, travelerModal],
  [SETTINGS_PREFIX, settingsModal],
]);

export async function routeComponent(interaction, ctx) {
  const handler = componentRoutes.get(interaction.customId.split('|')[0]);
  if (!handler) return false;
  await handler(interaction, ctx);
  return true;
}

export async function routeModal(interaction, ctx) {
  const handler = modalRoutes.get(interaction.customId.split('|')[0]);
  if (!handler) return false;
  await handler(interaction, ctx);
  return true;
}
