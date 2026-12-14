// A TV or anime show's title, from its folder name. The scanner stores it on
// every episode, and the show page finds the folder again from it (watch order,
// watch guide), so both must use this one function.
//
// A dot used as a word separator becomes a space ("Show.Name" -> "Show Name"),
// but a dot that ends an abbreviation, followed by a space, stays
// ("Dr. Stone", "Mr. Robot").
export function seriesTitleFromFolder(name: string): string {
  return name
    .replace(/\s*\(\d{4}\).*$/, '')
    .replace(/\s*\[.*?\]/g, '')
    .replace(/\.(?!\s)/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}
