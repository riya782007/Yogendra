export const dynamic = "force-dynamic";
// AI image generation (Gemini/OpenAI) routinely takes 15–40s; without this the Vercel function is
// killed at the default 10s and the "Generate/＋Model/＋Stand" click dies silently with no image.
export const maxDuration = 60;
import { notFound, redirect } from "next/navigation";
import { getStudioData } from "@/lib/supabase/queries";
import { requirePerm } from "@/lib/auth";
import { GeminiStudio } from "@/components/admin/GeminiStudio";

export const metadata = { title: "Owner Console · Product Photos" };

export default async function StudioPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  if (!(await requirePerm("catalog.ai")) && !(await requirePerm("catalog.view"))) redirect("/admin/dashboard?denied=photos");
  const data = await getStudioData(params.id);
  if (!data) notFound();
  return (
    <main className="p-4 sm:p-8 bg-cream/40 min-h-screen">
      <GeminiStudio data={data as any} />
    </main>
  );
}
