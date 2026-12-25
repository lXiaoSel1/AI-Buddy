# AI Buddy 2.1.2

## Use your own Google subscription

Private character chats and manual group conversations can use the local Antigravity CLI on Windows x64. The tested combination is the official CLI 1.6.4, a personal Google AI Ultra plan and Gemini Helium. The desktop app alone is insufficient. Other versions, plans and models remain unavailable until verified.

1. Follow the [official CLI guide](https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli). Sign in to the official client with your own account. Turn off **Use AI Credits** in `/config` and check your plan and usage.
2. Open **AI connections**, then choose **Local Antigravity** under local AI. You can select the official `agy.exe` if discovery fails. Do not give AI Buddy a Google password, token or API key.
3. Check the connection without sending a message. Select `gemini-helium`, check again and review the plan, credits and available quota before saving. These checks contact the official service. The optional, separately confirmed greeting uses a real subscription request.
4. Select a global connection and enable online chat. You can assign a separate connection to each character. Characters without their own connection inherit the global one. If the global connection is Google, assign other group members separate ordinary connections or mute them. Repeat the check when it expires. If AI Buddy cannot verify the account, client build, quota or credit setting, it stops without falling back to an API. Check Google for actual usage and billing.

## Group turns

Keep one unmuted Google subscription character in the group. Send a message or advance once while idle to give that character the first opportunity to reply. Continue passes the turn to the remaining members. Automatic turns, other characters and retries cannot start another subscription request. On failure, stop the round and check usage before sending again. Other characters use their own configured connections.

Group Auto excludes subscription characters. Group photos, card games, background tasks and work do not use this route. The official client receives the character and conversation context needed for a reply. Group context can contain other people's messages. Make sure you may share that content.

## Private and group voice

Type your message in a Google private chat. Enable local voice to hear replies read aloud. In groups, each character uses their own voice. Reading replies aloud requires no additional Google request.

[Local voice 1.0.7](https://github.com/lXiaoSel1/AI-Buddy-Voice/releases/tag/v1.0.7) is a separate update that also works with 2.1.1. Update both installed engines together in the Extension Center. Breeze can reuse verified files. GPT-SoVITS needs new engine components. Allow 13 GB of free space.
