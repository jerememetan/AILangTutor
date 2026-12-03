export type BoardNotes = { text: string; translation: string; example: string };

export type RoomState = {
  whiteboard: { open: boolean; notes: BoardNotes | null };
};
