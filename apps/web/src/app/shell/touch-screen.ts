const query = matchMedia("(pointer: coarse)");

/** Whether what points is a finger, at this moment, however wide the window: a phone or a tablet. */
export const onTouchScreen = (): boolean => query.matches;
