import { Plugin } from "@opencode/plugin";

export default Plugin.define({
  id: "agent-platform",
  async setup() {
    console.log("info agent-platform plugin loaded (scaffold)");
    return () => {
      console.log("info agent-platform plugin unloaded");
    };
  },
});
