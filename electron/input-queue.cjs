function appendInput(queue, item) {
  const previous = queue[queue.length - 1];
  if (
    item.coalesceKey &&
    previous?.coalesceKey === item.coalesceKey &&
    previous.target === item.target &&
    previous.generation === item.generation &&
    previous.allowStale === item.allowStale
  ) {
    previous.parameters = item.parameters;
    return;
  }

  queue.push(item);
}

module.exports = { appendInput };
