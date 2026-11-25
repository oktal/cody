mod activity;
mod frames;
mod labels;
mod palette;
mod ui;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    frames::run_frame_loop()
}
