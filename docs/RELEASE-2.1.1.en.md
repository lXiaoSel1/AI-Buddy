# AI Buddy 2.1.1

- Usage now discovers local Antigravity, IDE and CLI records. Duplicate requests within a conversation count once. Missing values stay unavailable and active databases are checked again later. Closing during the first history scan stops it early and lets the next launch resume.
- Open Extensions again to see runtime setup progress, cancel a download or check its result. Restart preparation to resume a saved partial download. When the runtime is ready, AI Buddy checks the selected plugin plan again. You still confirm permissions.
- Bilibili vision requests reserve context for frames. Counting encoded image bytes as text could cut off responses prematurely. An already submitted vision request is never retried automatically at a higher output limit.
- With Bilibili Companion 2.0.19, some formatting errors can be resolved from saved responses. Insufficient evidence still pauses reading. Repeating a failed segment requires confirmation and may incur a new charge.
- Fixed network errors reported after a catalog request was cancelled and a premature runtime check during initial setup.
- Fixed a race that could lose a recorded draft when the group composer first appeared. You can still edit the draft and send it yourself.
