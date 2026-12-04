export type BoardNotes = { markdown: string };

export type RoomState = {
  whiteboard: { open: boolean; notes: BoardNotes | null };
};
