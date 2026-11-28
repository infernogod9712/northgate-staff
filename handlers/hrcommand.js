// hrcommand.js
// What every HR command shares: the permission check, and turning a roster error
// into a sentence HR can act on.

const { MessageFlags } = require('discord.js');
const { canManageHR, isBanned, BANNED_MESSAGE } = require('./permissions');
const { getServers, getSettings } = require('./settings');
const { isLaunched } = require('./vault');
const { labelFor } = require('./departments');
const { say } = require('./progress');

// Defers privately, then checks permission. Returns false after answering the
// person if they are not allowed, so the command must stop.
//
// A banned person is told they are banned rather than told which role they are
// missing, because the role is not the reason and handing them one would not
// help.
const VAULT_NOT_SET_UP = 'NorthGate Studios is running from the Vault, and the Vault is not set up for NorthOperations OS yet, so the HR role is not known there. A bot owner runs /config in the Vault (hr_role, log_channel, staff_report_channel). Until then only Staff Leadership in the staff hub can use HR commands.';

// Launched, but the Vault has no HR role saved. Never falls back to Main.
function vaultNotSetUp() {
  if (!isLaunched()) return false;
  return !getSettings(getServers().main).hrRole;
}

async function startHrCommand(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (isBanned(interaction.user.id)) {
    await interaction.editReply({ content: say.error(BANNED_MESSAGE) });
    return false;
  }
  if (await canManageHR(interaction.member)) return true;
  // In Vault mode the HR role is read from the Vault. If nobody has set the Vault
  // up yet, say that, instead of telling HR they lack a role they clearly have.
  if (vaultNotSetUp()) {
    await interaction.editReply({ content: say.error(VAULT_NOT_SET_UP) });
    return false;
  }
  await interaction.editReply({ content: say.error('You need the HR role, Staff Leadership, or Administrator to use this.') });
  return false;
}

function explain(err, who) {
  switch (err?.code) {
    case 'not_on_roster':
      return `${who} is not on the Official Staff Roster, so nothing was changed.${err.discordId ? ` No row has the Discord ID \`${err.discordId}\` in it: check that column on the sheet.` : ''}`;
    case 'multiple_rows':
      return `${who} is listed in more than one department (${err.departments.map(labelFor).join(', ')}). Run it again and pick the \`department\`.`;
    case 'not_in_department':
      return `${who} is not listed under that department. They are in: ${err.departments.map(labelFor).join(', ')}. Nothing was changed.`;
    case 'already_listed':
      return `${who} is already on the roster in that department, so nothing was changed.`;
    case 'wrong_status':
      return `Nothing was changed: ${who}'s status is ${err.current.join(' / ')}.`;
    case 'unchanged':
      return `Nothing was changed: that is already ${who}'s status.`;
    case 'verify':
      return `The change went through, but ${err.message}.`;
    case 'no_section':
    case 'layout':
      return `The roster does not look the way the bot expects (${err.message}), so nothing was changed.`;
    default:
      return `Could not update the roster: ${err?.message || 'unknown error'}. Nothing was changed.`;
  }
}

module.exports = { startHrCommand, explain, vaultNotSetUp, VAULT_NOT_SET_UP };
