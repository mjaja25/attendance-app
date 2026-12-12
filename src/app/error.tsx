"use client";

import Link from "next/link";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="register-shell items-center justify-center p-6 text-center">
      <div className="w-full max-w-[400px] border border-[#E5E9F0] rounded-[4px] bg-white p-5">
        <h1 className="text-[16px] font-bold text-[#103778]">
          Unable to Load Register View
        </h1>
        <p className="text-[13px] text-[#475569] mt-2 leading-[1.5]">
          {error.message || "An unexpected client error occurred. Your offline IndexedDB data remains safe."}
        </p>
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={() => reset()}
            className="flex-1 h-10 rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[13px] font-bold cursor-pointer"
          >
            Try Again
          </button>
          <Link
            href="/"
            className="h-10 px-4 rounded-[4px] border border-[#CBD5E1] bg-white text-[13px] font-semibold text-[#1A2233] inline-flex items-center"
          >
            Home
          </Link>
        </div>
      </div>
    </div>
  );
}
