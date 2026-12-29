// Lock a stable sibling. Atomic replacement changes the config inode, and several paths can name it.
export const configLock = (resolved: string): string => resolved + ".lock";
