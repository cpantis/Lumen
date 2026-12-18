\version "2.24.0"
\header { title = "Colinde pentru pian" subtitle = "Aranjament simplu – sub note: numele notelor (Do Re Mi)" tagline = ##f }
\paper { #(set-paper-size "a4") }

silentRH = { \key c \major \time 6/8
  g'8. a'16 g'8 e'4. | g'8. a'16 g'8 e'4. | d''4 d''8 b'4. | c''4 c''8 g'4. |
  a'4 a'8 c''8. b'16 a'8 | g'8. a'16 g'8 e'4. | a'4 a'8 c''8. b'16 a'8 | g'8. a'16 g'8 e'4. |
  d''4 d''8 f''8. d''16 b'8 | c''4. e''4. | c''8 g' e' g'8. f'16 d'8 | c'2. \bar "|." }
silentLH = { \key c \major \time 6/8
  <c e g>2. | <c e g>2. | <g, b, d>2. | <c e g>2. |
  <c f a>2. | <c e g>2. | <c f a>2. | <c e g>2. |
  <g, b, d>2. | <c e g>2. | <c e g>4. <g, b, f>4. | <c e g>2. }

joyRH = { \key c \major \time 2/4
  c''4 b'8. a'16 | g'4. f'8 | e'4 d' | c'4. g'8 | a'4. a'8 | b'4. b'8 | c''4. c''8 |
  c''8 b' a' g' | g'8. f'16 e'8 c''8 | c'' b' a' g' | g'8. f'16 e'8 e' |
  e' e' e' e'16 f' | g'4. f'16 e' | d'8 d' d' d'16 e' | f'4. e'16 d' |
  c'8 c''4 a'8 | g'8. f'16 e'8 f' | e'4 d' | c'2 \bar "|." }
joyLH = { \key c \major \time 2/4
  <c e g>2 | <c e g>2 | <c e g>4 <g, b, d> | <c e g>2 | <c f a>2 | <g, b, d>2 | <c e g>2 |
  <c e g>2 | <c e g>2 | <c e g>2 | <c e g>2 |
  <c e g>2 | <c e g>2 | <g, b, d>2 | <g, b, f>2 |
  <c f a>2 | <c e g>2 | <c e g>4 <g, b, d> | <c e g>2 }

\score {
  \header { piece = "O noapte preasfințită (Silent Night / Noapte de vis) – F. X. Gruber" }
  \new PianoStaff <<
    \new Staff \with { instrumentName = "M.D." } \silentRH
    \new NoteNames \with { printNotesLanguage = "italiano" } \silentRH
    \new Staff \with { instrumentName = "M.S." } { \clef bass \silentLH }
  >>
  \layout { }
  \midi { \tempo 4 = 60 }
}
\score {
  \header { piece = "Joy to the World – G. F. Handel / L. Mason" }
  \new PianoStaff <<
    \new Staff \with { instrumentName = "M.D." } \joyRH
    \new NoteNames \with { printNotesLanguage = "italiano" } \joyRH
    \new Staff \with { instrumentName = "M.S." } { \clef bass \joyLH }
  >>
  \layout { }
  \midi { \tempo 4 = 80 }
}
