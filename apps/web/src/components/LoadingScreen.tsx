import { useRouter } from "next/router";
import { useAppSelector } from "src/store";
import { selectLoadingState } from "src/store/loading";
import { ClosedNotebook } from "src/components/ClosedNotebook";
import { getPathRoot } from "src/utils/path";

export function LoadingScreen() {
  const router = useRouter();
  const pathRoot = getPathRoot(router.pathname);
  const loading = useAppSelector(selectLoadingState);
  const ignoredItems = {};

  if (!["/", "/[slug]"].includes(pathRoot)) {
    ignoredItems["editor"] = true;
  }

  if (
    Object.keys(loading).some((item) => loading[item] && !ignoredItems[item])
  ) {
    return (
      <div className="fixed inset-0 z-40 overflow-y-auto">
        <ClosedNotebook>
          <h1 className="font-print text-[32px] leading-[34px]">Loading...</h1>
        </ClosedNotebook>
      </div>
    );
  } else return null;
}
