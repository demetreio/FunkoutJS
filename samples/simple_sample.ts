export function initials(first: string, last: string) {
  function initial(name: string) {
    return name.trim().slice(0, 1).toUpperCase();
  }

  return initial(first) + initial(last);
}
