const { Client, GatewayIntentBits, Partials, ActionRowBuilder, ButtonBuilder, ButtonStyle, Events } = require('discord.js');
const { GoogleGenerativeAI } = require('@google/generative-ai');

const DISCORD_TOKEN = "DISCORD_BOT_TOKEN"; 
const GEMINI_API_KEY = "GEMINI_API_KEY";

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.GuildMembers
    ],
    partials: [Partials.Message, Partials.Channel]
});

const genAI = new GoogleGenerativeAI(GEMINI_API_KEY);

let config = {
    staffRoleId: null,
    targetCategoryId: null,
    targetChannelId: null,
    stoppedChannels: new Set(),
    lastStaffPing: new Map()
};

let isAiThinking = false; 
const prefix = '!';

const YOUTUBE_VIDEO_DATA = `
1. This video covers how to resolve all common errors.
`;

async function getAIResponse(userMessage, chatHistory, staffList, imageParts) {
    try {
        const model = genAI.getGenerativeModel({ model: "gemini-2.0-flash" });

        const systemInstruction = `
You are a chill member in this Discord server. 
Talk completely normal and casual, no forced AI, and no overly formal punctuation unless it fits naturally. Use everyday phrasing.

CRITICAL RULES:
1. If you do not know the answer, if the user's problem is too complex, OR if the user explicitly asks for a human/staff member, you MUST stop and reply starting with exactly "NEEDS_STAFF:" followed by a brief 1-sentence summary of their problem. 
   Example: "NEEDS_STAFF: The user is getting a 502 error on their panel and can't log in."
2. If the user uploads an image, scan it and use it to figure out their problem.
3. Do not try to guess if you don't know. Just use the NEEDS_STAFF trigger.

Your core source of truth for answering questions comes from this specific guide video (https://youtu.be/11YFkSDUhMA) and this website https://www.hostcustoms.com/
${YOUTUBE_VIDEO_DATA}

You also learn how to act and respond by watching what our server staff says.
Known server staff members: ${staffList.length > 0 ? staffList.join(', ') : 'None active in chat yet'}

Here is the recent context of this conversation. Look at how staff members address problems so you can follow their example:
${chatHistory}

The user just said: "${userMessage}"
Give them a short, relaxed response resolving their problem using the video details or staff methods. Keep it under 400 characters, and end casually by asking if they are good to go.
`;

        const promptData = [systemInstruction, ...imageParts];

        const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error("TIMEOUT")), 12000));
        
        const result = await Promise.race([model.generateContent(promptData), timeoutPromise]);
        return result.response.text();

    } catch (error) {
        if (error.message === "TIMEOUT") return "TIMEOUT_ERROR";
        if (error.status === 429) return "API_ERROR";
        
        console.error(error);
        return "NEEDS_STAFF: The AI encountered an unexpected error processing this.";
    }
}

client.once(Events.ClientReady, c => {
    console.log(`Logged in as ${c.user.tag}`);
});

client.on(Events.MessageCreate, async (message) => {
    if (message.author.bot) return;

    if (message.content.startsWith(prefix)) {
        const args = message.content.slice(prefix.length).trim().split(/ +/);
        const command = args.shift().toLowerCase();

        const isStaff = config.staffRoleId && message.member.roles.cache.has(config.staffRoleId);
        const hasManageChannels = message.member.permissions.has('ManageChannels');
        const hasAdmin = message.member.permissions.has('Administrator');

        if (command === 'help') {
            const helpMessage = `
**All Commands** (Simplified)
• \`!help\` - Shows this exact list of commands.
• \`!configure role <role_id>\` - Sets the Staff role.
• \`!configure channel <channel_id>\` - Restricts AI to one channel.
• \`!configure category <category_id>\` - Restricts AI to a category.
• \`!stopai\` - Stops the AI from talking in the current ticket.
• \`!startai\` - Allows the AI to talk in the current ticket again.
`;
            return message.reply(helpMessage);
        } else if (command === 'configure') {
            if (!hasAdmin) return message.reply("You need admin perms to configure this bot.");
            
            const setting = args[0];
            const value = args[1];

            if (!setting || !value) return message.reply("Format:\n`!configure role <role_id>`\n`!configure category <category_id>`\n`!configure channel <channel_id>`");

            if (setting === 'role') {
                config.staffRoleId = value;
                return message.reply(`✅ Staff role set to ID: \`${value}\``);
            } else if (setting === 'category') {
                config.targetCategoryId = value;
                return message.reply(`✅ Target category set to ID: \`${value}\``);
            } else if (setting === 'channel') {
                config.targetChannelId = value;
                return message.reply(`✅ Target channel set to ID: \`${value}\``);
            } else {
                return message.reply("Pick from: `role`, `category`, or `channel`. Example: `!configure role 1234567890`");
            }
        } else if (command === 'stopai') {
            if (!hasManageChannels && !isStaff) return message.reply("You do not have permission to stop the AI.");
            config.stoppedChannels.add(message.channel.id);
            return message.reply("🛑 AI is now muted in this ticket.");
        } else if (command === 'startai') {
            if (!hasManageChannels && !isStaff) return message.reply("You do not have permission to start the AI.");
            config.stoppedChannels.delete(message.channel.id);
            return message.reply("✅ AI is back online in this ticket.");
        } else {
            return message.reply(`Hmm, \`!${command}\` doesn't seem right. Did you mean to use \`!help\`?`);
        }
    }

    const isTargetChannel = config.targetChannelId && message.channel.id === config.targetChannelId;
    const isTargetCategory = config.targetCategoryId && message.channel.parentId === config.targetCategoryId;

    if ((isTargetChannel || isTargetCategory) && !config.stoppedChannels.has(message.channel.id)) {
        
        if (isAiThinking) return;
        isAiThinking = true;

        await message.channel.sendTyping();

        const imageParts = [];
        if (message.attachments.size > 0) {
            for (const [id, attachment] of message.attachments) {
                if (attachment.contentType && attachment.contentType.startsWith('image/')) {
                    try {
                        const response = await fetch(attachment.url);
                        const buffer = await response.arrayBuffer();
                        imageParts.push({
                            inlineData: { data: Buffer.from(buffer).toString('base64'), mimeType: attachment.contentType }
                        });
                    } catch (err) {
                        console.error("Failed to load image attachment", err);
                    }
                }
            }
        }

        const cachedMessages = await message.channel.messages.fetch({ limit: 10 });
        const chronologicalMessages = Array.from(cachedMessages.values()).reverse();

        let compiledHistory = "";
        let verifiedStaffNames = [];

        for (const msg of chronologicalMessages) {
            const isStaffMember = config.staffRoleId && msg.member?.roles.cache.has(config.staffRoleId);
            if (isStaffMember && !verifiedStaffNames.includes(msg.author.username)) {
                verifiedStaffNames.push(msg.author.username);
            }
            if (msg.content) {
                compiledHistory += `${isStaffMember ? '[STAFF] ' : ''}${msg.author.username}: ${msg.content}\n`;
            }
        }

        const aiResponse = await getAIResponse(message.content, compiledHistory, verifiedStaffNames, imageParts);

        if (aiResponse.startsWith("NEEDS_STAFF:") || aiResponse === "TIMEOUT_ERROR" || aiResponse === "API_ERROR") {
            const now = Date.now();
            const lastPing = config.lastStaffPing.get(message.channel.id) || 0;
            
            if (now - lastPing > 120000) {
                let summary = "The AI is taking too long or hit an API quota limit.";
                if (aiResponse.startsWith("NEEDS_STAFF:")) {
                    summary = aiResponse.replace("NEEDS_STAFF:", "").trim();
                }
                
                let pingRole = config.staffRoleId ? `<@&${config.staffRoleId}>` : "`[Staff Role Not Configured]`";
                let pingMessage = `Hey ${pingRole}, this user needs a human.\n\n**Summary:** ${summary}`;
                
                await message.reply(pingMessage);
                config.lastStaffPing.set(message.channel.id, now);
            } else {
                await message.reply("*(I've already pinged staff for you! They will be here shortly to help out.)*");
            }
        } else {
            const controlRow = new ActionRowBuilder()
                .addComponents(
                    new ButtonBuilder()
                        .setCustomId('resolved_ticket')
                        .setLabel('That fixed it!')
                        .setStyle(ButtonStyle.Success),
                    new ButtonBuilder()
                        .setCustomId('summon_staff')
                        .setLabel('I still need staff')
                        .setStyle(ButtonStyle.Danger),
                );

            await message.reply({ content: aiResponse, components: [controlRow] });
        }

        setTimeout(() => {
            isAiThinking = false;
        }, 5000); 
    }
});

client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isButton()) return;

    if (interaction.customId === 'resolved_ticket') {
        await interaction.reply({ content: 'Awesome! Glad that sorted it out for you.', ephemeral: false });
    } 
    
    if (interaction.customId === 'summon_staff') {
        if (!config.staffRoleId) {
            await interaction.reply({ content: 'No staff role has been configured yet. Use `!configure role <id>`', ephemeral: true });
            return;
        }
        await interaction.reply({ content: `<@&${config.staffRoleId}>, ${interaction.user} tried to help bro but still needs a hand.` });
    }
});

client.login(DISCORD_TOKEN);
