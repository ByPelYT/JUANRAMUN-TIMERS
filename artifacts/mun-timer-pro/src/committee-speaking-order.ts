export function moveSpeakingOrder(
  completeOrder: readonly number[],
  delegationId: number,
  direction: -1 | 1,
): number[] | null {
  const position = completeOrder.indexOf(delegationId);
  const nextPosition = position + direction;
  if (position < 0 || nextPosition < 0 || nextPosition >= completeOrder.length) {
    return null;
  }

  const nextOrder = [...completeOrder];
  [nextOrder[position], nextOrder[nextPosition]] = [
    nextOrder[nextPosition],
    nextOrder[position],
  ];
  return nextOrder;
}

export function advanceSpeakingOrder(queue: readonly number[]): number[] {
  return queue.slice(1);
}
