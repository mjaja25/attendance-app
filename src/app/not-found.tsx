import Link from "next/link";

export default function NotFound() {
  return (
    <div className="register-shell items-center justify-center p-6 text-center">
      <div className="w-full max-w-[400px] border border-[#E5E9F0] rounded-[4px] bg-white p-5">
        <p className="text-[11.5px] font-bold uppercase tracking-[0.06em] text-[#64748B] tabular-mono">
          404 • Page Not Found
        </p>
        <h1 className="text-[16px] font-bold text-[#103778] mt-1">
          Register Page Not Found
        </h1>
        <p className="text-[13px] text-[#475569] mt-2 leading-[1.5]">
          The requested page does not exist in this attendance register.
        </p>
        <Link
          href="/"
          className="mt-4 h-10 w-full rounded-[4px] bg-[#103778] hover:bg-[#0B2859] text-white text-[13px] font-bold inline-flex items-center justify-center"
        >
          Return to Roll Call
        </Link>
      </div>
    </div>
  );
}
