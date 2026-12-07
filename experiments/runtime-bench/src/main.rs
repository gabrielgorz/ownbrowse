// Deliberately not a browser: limited HTML blocks, fixed layout, bitmap text, no CSS/JS/network.
use font8x8::{BASIC_FONTS, UnicodeFonts};
use std::{env, fs, io, time::Instant};

const FIXTURE: &str = include_str!("../fixture.html");
const WIDTH: usize = 900;
const HEIGHT: usize = 640;

#[derive(Debug, PartialEq)]
struct Block<'a> {
    text: &'a str,
    heading: bool,
    indent: bool,
}

fn blocks(mut html: &str) -> Vec<Block<'_>> {
    let mut out = Vec::new();
    while let Some(start) = html.find('<') {
        html = &html[start + 1..];
        let Some(end) = html.find('>') else { break };
        let tag = &html[..end];
        html = &html[end + 1..];
        let closing = match tag {
            "h1" => "</h1>",
            "p" => "</p>",
            "li" => "</li>",
            "script" => "</script>",
            "style" => "</style>",
            _ => continue,
        };
        let Some(next) = html.find(closing) else { break };
        if tag != "script" && tag != "style" {
            out.push(Block { text: html[..next].trim(), heading: tag == "h1", indent: tag == "li" });
        }
        html = &html[next + closing.len()..];
    }
    out
}

fn draw(pixels: &mut [u8], text: &str, mut x: usize, y: usize, scale: usize, limit: usize, color: [u8; 3]) {
    for c in text.chars() {
        if x + 8 * scale >= limit { break }
        let font = BASIC_FONTS.get(c).unwrap_or([0; 8]);
        for (dy, line) in font.into_iter().enumerate() {
            for dx in 0..8 {
                if line & (1 << dx) == 0 { continue }
                for sy in 0..scale {
                    for sx in 0..scale {
                        let py = y + dy * scale + sy;
                        if py >= HEIGHT { continue }
                        let i = (py * WIDTH + x + dx * scale + sx) * 3;
                        pixels[i..i + 3].copy_from_slice(&color);
                    }
                }
            }
        }
        x += 8 * scale;
    }
}

fn render(nav: &[Block], main: &[Block], sidebar: usize, pixels: &mut [u8]) {
    for row in pixels.chunks_exact_mut(WIDTH * 3) {
        let (left, right) = row.split_at_mut(sidebar * 3);
        for pix in left.chunks_exact_mut(3) { pix.copy_from_slice(&[32, 44, 67]); }
        for pix in right.chunks_exact_mut(3) { pix.copy_from_slice(&[18, 24, 38]); }
    }
    for (group, left, right) in [(nav, 20, sidebar), (main, sidebar + 20, WIDTH)] {
        let mut y = 20;
        for row in group {
            let (scale, color, advance) = if row.heading { (2, [131, 200, 255], 28) } else { (1, [231, 237, 247], 18) };
            draw(pixels, row.text, left + usize::from(row.indent) * 12, y, scale, right, color);
            y += advance;
        }
    }
}

fn split<'a>(html: &'a str, start: &str, stop: &str) -> Vec<Block<'a>> {
    html.split_once(start).and_then(|(_, s)| s.split_once(stop)).map_or_else(Vec::new, |(s, _)| blocks(s))
}

fn main() -> io::Result<()> {
    let started = Instant::now();
    let mut args = env::args().skip(1);
    let output = args.next().unwrap_or_else(|| "ownbrowse-bench.ppm".into());
    let samples: usize = args.next().and_then(|n| n.parse().ok()).unwrap_or(30);
    let nav = split(FIXTURE, "<nav>", "</nav>");
    let body = split(FIXTURE, "<main>", "</main>");
    let mut pixels = vec![0; WIDTH * HEIGHT * 3];
    render(&nav, &body, 220, &mut pixels);
    let ready = started.elapsed().as_secs_f64() * 1000.;
    println!("READY {ready:.6}");
    use std::io::Write;
    let mut file = io::BufWriter::new(fs::File::create(output)?);
    write!(file, "P6\n{WIDTH} {HEIGHT}\n255\n")?;
    file.write_all(&pixels)?;
    file.flush()?;
    let mut elapsed = Vec::new();
    for i in 0..samples.min(10000) {
        let start = Instant::now();
        render(&nav, &body, if i % 2 == 0 {150} else {220}, &mut pixels);
        std::hint::black_box(&pixels);
        elapsed.push(start.elapsed().as_secs_f64() * 1000.);
    }
    println!("LAYOUT {elapsed:?}");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_only_supported_fixture_nodes() {
        let content = "<h1>Title</h1><script><p>Ignored</p></script><ul><li>Link</li></ul>";
        assert_eq!(blocks(content), [
            Block { text: "Title", heading: true, indent: false },
            Block { text: "Link", heading: false, indent: true },
        ]);
    }

    #[test]
    fn layout_change_moves_sidebar_edge_and_text_is_drawn() {
        let nav = split(FIXTURE, "<nav>", "</nav>");
        let main = split(FIXTURE, "<main>", "</main>");
        let mut canvas = vec![0; WIDTH * HEIGHT * 3];
        render(&nav, &main, 220, &mut canvas);
        assert_eq!(&canvas[170 * 3..170 * 3 + 3], &[32, 44, 67]);
        assert!(canvas.chunks_exact(3).any(|pixel| pixel == [131, 200, 255]));
        render(&nav, &main, 150, &mut canvas);
        assert_eq!(&canvas[170 * 3..170 * 3 + 3], &[18, 24, 38]);
    }
}
