// The ticket access middleware accepts at most 500 IDs per request.
export async function markTicketsSeen(ids, send) {
  for (let offset = 0; offset < ids.length; offset += 500) {
    const batch = ids.slice(offset, offset + 500);
    const { count } = await send(batch);
    if (count !== batch.length) throw new Error("Incomplete ticket read");
  }
}
