import { Suspense } from "react";
import VideoAppClient, { type SearchParams } from "./VideoAppClient";

export default function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  return (
    <Suspense fallback={null}>
      <VideoAppClient searchParams={searchParams} />
    </Suspense>
  );
}
