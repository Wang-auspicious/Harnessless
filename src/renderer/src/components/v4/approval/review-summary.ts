export function reviewText(text: string) {
  return text
    .trim()
    .replace(
      /^(?:(?:\[(?:veto|blocking|advisory|warning|critical|info)\]|(?:veto|blocking|advisory)\s*[:：])\s*)+/i,
      '',
    )
    .replace(/^\[[^\]\n]+#L\d+(?:-L?\d+)?\]\s*/, '');
}

export function reviewSummary(item: {claim: string; proposedFix: string}) {
  const lines = reviewText(item.claim).split(/\s+[|｜]\s+/);
  const claim = lines.shift() ?? '';
  const reference = claim.search(/[：:]\s*`[^`]+(?:#L\d+|\.\w+\/?)`/);
  const observation = reference > 0 ? claim.slice(0, reference) : claim;
  const evidence = reference > 0 ? claim.slice(reference + 1).trim() : '';
  const impact = lines.length >= 2 ? lines.shift() : undefined;
  const remedy = [
    ...new Set([...lines, item.proposedFix].map(reviewText).filter(Boolean)),
  ].join('\n\n');
  const options = remedy.match(
    /^二选一[：:]\s*(.+?)[，,；;]\s*或(?:者)?(.+?)(?:[，,；;]\s*(二者.+))?$/s,
  );
  const suggestion = options
    ? [
        '1. ' + options[1],
        '2. ' + options[2],
        options[3] ? '\n' + options[3] : '',
      ].join('\n')
    : remedy;
  const headline =
    observation
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*/g, '')
      .split(/[。；\n]/)[0] || observation;
  return {observation, evidence, impact, suggestion, headline};
}
