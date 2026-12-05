const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, SlashCommandBuilder } = require('discord.js');
const { startHrCommand, explain } = require('../handlers/hrcommand');
const { getWriter, formatDate } = require('../handlers/rosterWriter');
const { byValue, hiringChoices } = require('../handlers/departments');
const { welcomeEmbed, dm } = require('../handlers/hrnotices');
const { pendingHire, clearPendingHire } = require('../handlers/botcomms');
const { getNewHireManager } = require('../handlers/newhires');
const { say, createInteractionProgress, withProgress, ProgressFailure } = require('../handlers/progress');
const { getSettings } = require('../handlers/settings');

async function testTicketStatus(interaction) {
  const channel = interaction.channel;
  if (/(?:^|\s)test:1(?:\s|$)/.test(channel?.topic || '')) return 'test';
  if (!/^hiring-\d+(?:-|$)/i.test(channel?.name || '')) return 'regular';

  const ticketBot = getSettings(interaction.guild.id).ticketBot;
  if (!ticketBot || !channel.messages?.fetch) return 'unknown';
  try {
    const messages = await channel.messages.fetch({ after: channel.id, limit: 10 });
    const testMessage = messages.find((message) => message.author.id === ticketBot &&
      message.embeds?.some((embed) => embed.description?.includes('Developer test ticket.')));
    return testMessage ? 'test' : 'regular';
  } catch (error) {
    console.error('[hire] could not check the ticket for an earlier test marker:', error);
    return 'unknown';
  }
}

async function confirmTestHire(interaction, status) {
  const confirmId = `test_hire_confirm_${interaction.id}`;
  const cancelId = `test_hire_cancel_${interaction.id}`;
  const message = await interaction.editReply({
    content: say.warn(`${status === 'test' ? 'This is a test ticket' : 'The bot could not verify whether this is a test ticket'}, but this hire will edit the official spreadsheet and perform the normal hiring actions. Confirm to proceed or cancel to leave everything unchanged.`),
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(confirmId).setLabel('Confirm').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(cancelId).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    )],
  });
  let answer;
  try {
    answer = await message.awaitMessageComponent({
      componentType: ComponentType.Button,
      filter: (button) => button.user.id === interaction.user.id && [confirmId, cancelId].includes(button.customId),
      time: 60_000,
    });
  } catch (error) {
    if (error.code !== 'InteractionCollectorError') throw error;
    await interaction.editReply({ content: say.warn('Confirmation expired. Nothing was changed.'), components: [] });
    return false;
  }
  await answer.deferUpdate();
  if (answer.customId === cancelId) {
    await interaction.editReply({ content: say.info('Hire cancelled. Nothing was changed.'), components: [] });
    return false;
  }
  await interaction.editReply({ content: say.info('Confirmation received. Starting the hire.'), components: [] });
  return true;
}

// /hire [department] [sheet_rank] [rank] [user] [roblox_id] [nickname]
// Adds the person to the bottom of their department on the Official Staff Roster
// (New Hire, 0 stars, today's date, no warnings or infractions; New Hire turns
// into Active two weeks later unless HR changes it first, see
// handlers/newhires.js) with their title in
// the Roles column, gives them the rank role, then welcomes them in this channel
// with a link to the staff handbook and DMs them a copy.
//
// In a hiring ticket, the ticket bot has already sent bc!hire with the person's
// Discord ID, nickname and Roblox ID (handlers/botcomms.js). Run /hire in that
// ticket with only department, sheet_rank and rank, and the rest is filled in.
// Anything typed into user, roblox_id or nickname still wins, and the ticket's
// details are only ever used for the person they were sent about. Outside a
// ticket, with no nickname typed, the roster gets their Discord username.
//
// sheet_rank and rank match /promote on purpose: one name for one idea across the
// commands HR uses together.
//
// Checked before anything changes: they are in this server, and the bot is allowed
// to give that role. Then the roster, then the role, then the welcome. Nobody is
// welcomed unless they made it onto the roster, because a welcome for someone who
// is not on it is exactly the mismatch HR would then have to find by hand.
module.exports = {
  data: new SlashCommandBuilder()
    .setName('hire')
    .setDescription('Hire someone onto the staff team: roster, rank role, and a welcome')
    .addStringOption((o) => o
      .setName('department')
      .setDescription('The department they are joining')
      .setRequired(true)
      .addChoices(...hiringChoices()))
    .addStringOption((o) => o
      .setName('sheet_rank')
      .setDescription('Their title on the roster, for example Community Staff')
      .setRequired(true)
      .setMaxLength(100))
    .addRoleOption((o) => o.setName('rank').setDescription('The rank role to give them').setRequired(true))
    .addUserOption((o) => o.setName('user').setDescription('The person being hired. Leave empty in a hiring ticket to use the ticket\'s details'))
    .addStringOption((o) => o.setName('roblox_id').setDescription('Their Roblox user ID. Leave empty in a hiring ticket to use the ticket\'s').setMaxLength(20))
    .addStringOption((o) => o
      .setName('nickname')
      .setDescription('Name for the roster. Leave empty to use the ticket\'s, or their Discord username')
      .setMaxLength(50)),

  async execute(interaction) {
    if (!(await startHrCommand(interaction))) return;

    const channelId = interaction.channelId || interaction.channel?.id;
    const pending = pendingHire(channelId);
    const picked = interaction.options.getUser('user');

    let target = picked;
    if (!target && pending) target = await interaction.client.users.fetch(pending.discordId).catch(() => null);
    if (!target) {
      return interaction.editReply({
        content: say.error(pending
          ? `The ticket bot sent a Discord ID (${pending.discordId}) that I cannot find. Pick the \`user\`. Nothing was changed.`
          : 'Pick the `user` to hire. In a hiring ticket this comes from the bc!hire NorthCore posts in #bc-comms, but I have none saved for this ticket. Fill in `user`, `nickname` and `roblox_id` yourself. Nothing was changed.'),
      });
    }
    if (target.bot) return interaction.editReply({ content: say.error('Bots cannot be put on the staff roster.') });

    // The ticket's details only count for the person they were sent about.
    const ticket = pending && pending.discordId === target.id ? pending : null;

    const department = byValue(interaction.options.getString('department'));
    const title = interaction.options.getString('sheet_rank').trim();
    const rank = interaction.options.getRole('rank');
    const robloxId = (interaction.options.getString('roblox_id') || ticket?.robloxId || '').trim();
    if (robloxId && !/^\d+$/.test(robloxId)) {
      return interaction.editReply({ content: say.error('That Roblox ID is not a number. Leave it empty if you do not have it yet.') });
    }

    const member = await interaction.guild.members.fetch(target.id).catch(() => null);
    if (!member) return interaction.editReply({ content: say.error(`<@${target.id}> is not in this server, so I cannot give them the rank role. Nothing was changed.`) });

    // The @everyone role shares the server's id and can never be given.
    if (rank.id === interaction.guild.id) {
      return interaction.editReply({ content: say.error('@everyone is not a rank role. Pick the actual rank role. Nothing was changed.') });
    }

    // See handlers/rankcommand.js: compared to false on purpose.
    if (rank.editable === false) {
      return interaction.editReply({ content: say.error(`I cannot give **${rank.name}**: my bot role has to be ABOVE it and I need Manage Roles. Nothing was changed.`) });
    }

    // Their Discord username, not their nickname in this server. A server nickname
    // is often a rank tag or a joke, and the roster wants the name that follows the
    // person across the whole community.
    const nickname = (interaction.options.getString('nickname') || ticket?.nickname || target.username).trim();

    const testStatus = await testTicketStatus(interaction);
    if (testStatus !== 'regular') {
      if (!(await confirmTestHire(interaction, testStatus))) return;
    }

    const progress = createInteractionProgress(interaction, `Hiring ${target.username}`, [
      `Add them to **${department.label}** on the roster`,
      `Give them **${rank.name}**`,
      'Post the welcome in this channel',
      'DM them a copy of the welcome',
    ]);

    return withProgress(async () => {
      await progress.start();

      let activeAt = null;
      await progress.runStep(0, async () => {
        try {
          await getWriter().hire({
            nickname,
            discordId: target.id,
            robloxId,
            role: title,
            section: department.section,
            date: formatDate(Date.now()),
          });
        } catch (err) {
          throw new ProgressFailure(explain(err, `<@${target.id}>`));
        }

        // Used, so it is not kept a moment longer than needed.
        if (ticket) clearPendingHire(channelId);

        // They are on the roster as New Hire. Start their two weeks. A failure here
        // leaves them as New Hire for HR to change by hand, and must not undo a hire
        // that has already happened.
        try {
          activeAt = getNewHireManager().track({ discordId: target.id, department: department.section, by: interaction.user.id }).activeAt;
        } catch (err) {
          console.error('[hire] could not start the New Hire period:', err.message);
        }
      });

      let roleProblem = null;
      await progress.softStep(1, async () => {
        try {
          await member.roles.add(rank.id, `Hired by ${interaction.user.username} into ${department.label}`);
          return true;
        } catch (err) {
          roleProblem = `They are on the roster, but I could not give them **${rank.name}**: ${err.message}.`;
          return false;
        }
      });

      const embed = welcomeEmbed({ user: target, nickname, department: department.label, role: title, hiredBy: interaction.user });
      const posted = await progress.softStep(2, () => (interaction.channel
        ? interaction.channel
          .send({ content: `<@${target.id}>`, embeds: [embed], allowedMentions: { users: [target.id] } })
          .then(() => true, () => false)
        : false));
      const dmed = await progress.softStep(3, () => dm(target, embed));
      require('../handlers/hrpanel').refreshSoon();

      const lines = [say.ok(roleProblem
        ? `Hired <@${target.id}> into **${department.label}** as **${title}** and added them to the roster.`
        : `Hired <@${target.id}> into **${department.label}** as **${title}**, gave them <@&${rank.id}>, and added them to the roster.`)];
      lines.push(activeAt
        ? say.info(`Their status is **New Hire**. It becomes **Active** by itself on <t:${Math.floor(activeAt / 1000)}:D>, unless it is changed before then.`)
        : say.warn('Their status is **New Hire**, but I could not start the two week timer, so change it to Active by hand when they are ready.'));
      if (ticket) lines.push(say.info(`Used the ticket bot's details: nickname **${nickname}**${robloxId ? `, Roblox ID ${robloxId}` : ''}.`));
      if (pending && !ticket) lines.push(say.info(`This ticket's bc!hire details are for <@${pending.discordId}>, not them, so they were not used.`));
      if (roleProblem) lines.push(say.warn(roleProblem));
      if (!posted) lines.push(say.warn('I could not post the welcome message in this channel.'));
      if (!dmed) lines.push(say.warn('Their DMs are closed, so they did not get a copy of the welcome.'));
      await progress.complete(lines.join('\n'));
    });
  },
};
