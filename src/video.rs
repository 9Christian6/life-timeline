use std::{
    fs, io,
    path::Path,
    process::{Command, Stdio},
};

const SCALE: &str = "scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2";
const SDR: &str = "zscale=transfer=linear:npl=100,format=gbrpf32le,tonemap=hable:desat=1,zscale=primaries=bt709:transfer=bt709:matrix=bt709:range=limited,format=yuv420p";

pub fn make_compatible(input: &Path, output: &Path) -> io::Result<()> {
    let transfer = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "V:0",
            "-show_entries",
            "stream=color_transfer",
            "-of",
            "csv=p=0",
        ])
        .arg(input)
        .stderr(Stdio::null())
        .output()
        .ok();
    let hdr = transfer.as_ref().is_some_and(|probe| {
        matches!(
            String::from_utf8_lossy(&probe.stdout).trim(),
            "arib-std-b67" | "smpte2084"
        )
    });
    let filter = if hdr {
        format!("{SCALE},{SDR}")
    } else {
        SCALE.into()
    };

    let temporary = output.with_extension("tmp.mp4");
    let result = Command::new("ffmpeg")
        .args(["-nostdin", "-v", "error", "-y", "-threads", "2", "-i"])
        .arg(input)
        .args([
            "-map",
            "0:V:0",
            "-map",
            "0:a:0?",
            "-map_metadata",
            "-1",
            "-map_chapters",
            "-1",
            "-filter_threads",
            "1",
            "-vf",
            &filter,
            "-c:v",
            "libx264",
            "-threads",
            "2",
            "-preset",
            "veryfast",
            "-crf",
            "22",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-movflags",
            "+faststart",
        ])
        .arg(&temporary)
        .output()
        .and_then(|process| {
            if process.status.success() {
                fs::rename(&temporary, output)
            } else {
                Err(io::Error::other(
                    String::from_utf8_lossy(&process.stderr).trim(),
                ))
            }
        });
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}
