const TAGS_FLAG = "--tags";
const DEFAULT_TAG_EXPRESSION = "not @queue-pending";

const isTagsArg = (arg) => arg === TAGS_FLAG || arg.startsWith(`${TAGS_FLAG}=`);

// Scenarios tagged @queue-pending are skipped unless the caller passes its own --tags.
export const buildCucumberArgs = (callerArgs) =>
  callerArgs.some(isTagsArg) ? [...callerArgs] : [TAGS_FLAG, DEFAULT_TAG_EXPRESSION, ...callerArgs];
