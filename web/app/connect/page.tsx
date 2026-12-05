import { Suspense } from "react";
import ConnectClient, { type SearchParams } from "./ConnectClient";

export default function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  return (
    <Suspense fallback={null}>
      <ConnectClient searchParams={searchParams} />
    </Suspense>
  );
}
