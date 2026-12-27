// Cucumber runs every scenario unless the caller narrows the run with its own arguments.
export const buildCucumberArgs = (callerArgs) => [...callerArgs];
