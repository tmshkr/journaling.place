/** Waits for a time, or until the browser is online again. */
export function waitOrOnline(time: number) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      window.removeEventListener("online", finish);
      resolve();
    };
    const timer = setTimeout(finish, time);
    window.addEventListener("online", finish);
  });
}
