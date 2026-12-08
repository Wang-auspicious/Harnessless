export function isConfiguredVerifyCommand(command: string): boolean {
  const normalized = command.trim().replace(/\s+/g, ' ');
  return (
    normalized !== '' &&
    !normalized
      .split(/\s*(?:&&|\|\||;|\|)\s*/)
      .some(step =>
        /^(?:git\s+status(?:\s|$)|echo(?:\s|$)|(?:true|exit\s+0|:)$)/i.test(
          step,
        ),
      )
  );
}
