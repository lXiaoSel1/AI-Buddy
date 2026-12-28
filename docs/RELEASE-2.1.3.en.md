# AI Buddy 2.1.3

## Choose a model and reasoning effort in Local Antigravity

As with local Codex, you can now choose a model by name, check its ID and select a reasoning effort. Existing Codex connections stay unchanged. Local Antigravity supports the official CLI 1.6.4 on Windows x64 with a personal Google AI Ultra plan.

1. Follow the [official CLI guide](https://antigravity.google/docs/getting-started/?app=antigravity&tab=cli). Sign in to the official client with your own account. Turn off **Use AI Credits** in `/config` and check your plan and usage.
2. Open **AI connections**, then choose **Local Antigravity** under local AI. You can select the official `agy.exe` if discovery fails. Do not give AI Buddy a Google password, token or API key.
3. Opening the editor checks models and plan details through the official client without sending a chat message. Use **Load model list** to refresh. Our test account returned eight models. Choose from the names and IDs your client provides. Switching models checks quota again and resets effort to the model default. Some models offer low, medium, high and xhigh. Models with fixed effort use only the default. This CLI version has no separate speed setting. Review your quota before saving. The optional message test requires confirmation and uses subscription quota.
4. Select a global connection and enable online chat. You can assign a separate connection to each character. Characters without their own connection inherit the global one. If the global connection is Google, assign other group members separate ordinary connections or mute them. Repeat the check when it expires. If AI Buddy cannot verify the account, client build, quota or credit setting, it stops without falling back to an API. Check Google for actual usage and billing.

## Group turns

Keep one unmuted Google subscription character in the group. Send a message or advance once while idle to give that character the first opportunity to reply. Continue passes the turn to the remaining members. Automatic turns, other characters and retries cannot start another subscription request. On failure, stop the round and check usage before sending again. Other characters use their own configured connections.

Group Auto excludes subscription characters. Group photos, card games, background tasks and work do not use this route. The official client receives the character and conversation context needed for a reply. Group context can contain other people's messages. Make sure you may share that content.

## Private and group voice

Type your message in a Google private chat. Enable local voice to hear replies read aloud. In groups, each character uses their own voice. Reading replies aloud requires no additional Google request.

## Update

Check for updates in **General settings → Local installation**, or back up your saves and point the [Windows x64 installer](https://github.com/lXiaoSel1/AI-Buddy/releases/download/v2.1.3/AI-Buddy-Setup-2.1.3-win-x64.exe) at your existing installation. [Local Voice 1.0.7](https://github.com/lXiaoSel1/AI-Buddy-Voice/releases/tag/v1.0.7) remains a separate extension. If you already have it, you can keep it installed.
