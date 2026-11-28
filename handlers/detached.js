// detached.js
// While NorthCore OS runs from the Vault, the original Main is treated as taken
// over (handlers/vault.js). These answer anything that comes from it.

const { MessageFlags } = require('discord.js');
const { isDetachedGuild } = require('./settings');
const { DETACHED_MESSAGE } = require('./vault');

// Commands, buttons and forms from a cut-off Main. Returns true when it answered,
// so the caller must stop.
async function refuseDetachedInteraction(interaction) {
  if (!isDetachedGuild(interaction.guildId)) return false;
  if (interaction.isAutocomplete?.()) {
    await interaction.respond([]).catch(() => {});
  } else if (interaction.isRepliable?.()) {
    await interaction.reply({ content: DETACHED_MESSAGE, flags: MessageFlags.Ephemeral }).catch(() => {});
  }
  return true;
}

// Messages in a cut-off Main. Prefix commands get the notice; everything else is
// ignored. Returns true when the message is from a cut-off Main.
async function refuseDetachedMessage(message) {
  if (!isDetachedGuild(message.guild?.id)) return false;
  if (/^\s*(d!|n!)/i.test(message.content || '')) {
    await message.reply({ content: DETACHED_MESSAGE, allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
  }
  return true;
}

module.exports = { refuseDetachedInteraction, refuseDetachedMessage };
