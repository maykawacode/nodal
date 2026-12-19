#!/usr/bin/env python3
"""Generate the bundled "Favorite Movies" example (100 films, 1980-1999).

Links come from shared top-billed leads, directors, and tags (genre, style, setting,
theme). A shared lead alone is a strong link (LEAD_FLOOR), a shared director a solid
one (DIRECTOR_FLOOR); tag matches start low and scale with similarity, with rare tags
weighted above common ones. Direction follows release order: an older film points to a
newer one it plausibly influenced (>= MIN_INFLUENCE_GAP years apart); closer releases
are contemporaries and get a non-directional link.

Usage:
  python3 App/tools/movies_dataset.py           # print stats only
  python3 App/tools/movies_dataset.py --write   # rewrite the generated block in src/sample-data.js
"""
import argparse
import math
import re
from collections import Counter
from itertools import combinations
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SAMPLE_DATA = ROOT / "src" / "sample-data.js"
BEGIN = "// BEGIN GENERATED: movies (App/tools/movies_dataset.py)"
END = "// END GENERATED: movies"

DATASET_NAME = "Favorite Movies.csv"
DATASET_SUBTITLE = "commonalities in type and actors"

# Tag similarity weights (rarity-weighted overlap per tag family, summed)
W_GENRE, W_STYLE, W_SETTING, W_THEME = 0.20, 0.30, 0.25, 0.25

# Link strength: each tier spreads its links across its range by rank of tag
# similarity, so strengths vary widely instead of bunching near the floor.
LEAD_RANGE = (0.60, 0.95)       # any shared lead is linked at >= 0.6
DIRECTOR_RANGE = (0.40, 0.80)
TAG_RANGE = (0.20, 0.70)
EXTRA_LEAD_BONUS = 0.05         # per additional shared lead
MAX_SCORE = 0.95

# Which links exist: every shared lead or director, plus tag-only matches above a
# fixed bar (so distinctive films get few links and well-connected ones many).
TAG_KEEP = 0.26                 # normalized tag similarity a tag-only match must reach
MIN_LINKS = 2                   # safety net: films below this get their best tag matches
MIN_INFLUENCE_GAP = 2           # years apart before a link gets a direction

# (title, year, genres, style tags, top-billed leads)
MOVIES = [
    ("The Empire Strikes Back", 1980, "sci-fi adventure fantasy", "space-opera franchise practical-effects blockbuster", ["Mark Hamill", "Harrison Ford", "Carrie Fisher"]),
    ("Airplane!", 1980, "comedy", "spoof deadpan", ["Robert Hays", "Julie Hagerty", "Leslie Nielsen"]),
    ("Caddyshack", 1980, "comedy sports", "snl-comedy ensemble", ["Chevy Chase", "Rodney Dangerfield", "Bill Murray"]),
    ("The Blues Brothers", 1980, "comedy music action", "snl-comedy car-chase road-movie", ["John Belushi", "Dan Aykroyd"]),
    ("Raging Bull", 1980, "drama sports biography", "character-study prestige gritty", ["Robert De Niro", "Cathy Moriarty", "Joe Pesci"]),
    ("The Shining", 1980, "horror thriller", "psychological-horror slow-burn", ["Jack Nicholson", "Shelley Duvall"]),
    ("Raiders of the Lost Ark", 1981, "adventure action", "pulp-serial franchise practical-effects blockbuster", ["Harrison Ford", "Karen Allen"]),
    ("Blade Runner", 1982, "sci-fi thriller", "tech-noir dystopian neo-noir cult-classic", ["Harrison Ford", "Rutger Hauer", "Sean Young"]),
    ("E.T. the Extra-Terrestrial", 1982, "sci-fi family adventure", "kids-adventure friendly-alien blockbuster tearjerker suburban", ["Henry Thomas", "Dee Wallace", "Drew Barrymore"]),
    ("Tron", 1982, "sci-fi action", "computer-world cgi-milestone cult-classic", ["Jeff Bridges", "Bruce Boxleitner"]),
    ("The Thing", 1982, "horror sci-fi", "creature-feature practical-effects paranoia cult-classic", ["Kurt Russell"]),
    ("Return of the Jedi", 1983, "sci-fi adventure fantasy", "space-opera franchise practical-effects blockbuster", ["Mark Hamill", "Harrison Ford", "Carrie Fisher"]),
    ("Trading Places", 1983, "comedy", "snl-comedy fish-out-of-water satire", ["Dan Aykroyd", "Eddie Murphy"]),
    ("Scarface", 1983, "crime drama", "gangster-epic rise-and-fall violent", ["Al Pacino", "Michelle Pfeiffer"]),
    ("The Terminator", 1984, "sci-fi action thriller", "tech-noir time-travel killer-machine franchise", ["Arnold Schwarzenegger", "Linda Hamilton", "Michael Biehn"]),
    ("Ghostbusters", 1984, "comedy fantasy", "snl-comedy supernatural-comedy blockbuster practical-effects", ["Bill Murray", "Dan Aykroyd", "Sigourney Weaver"]),
    ("Indiana Jones and the Temple of Doom", 1984, "adventure action", "pulp-serial franchise practical-effects", ["Harrison Ford", "Kate Capshaw"]),
    ("Gremlins", 1984, "horror comedy fantasy", "creature-feature practical-effects suburban", ["Zach Galligan", "Phoebe Cates"]),
    ("A Nightmare on Elm Street", 1984, "horror", "slasher supernatural-horror franchise", ["Heather Langenkamp", "Robert Englund", "Johnny Depp"]),
    ("Back to the Future", 1985, "sci-fi comedy adventure", "time-travel franchise blockbuster suburban", ["Michael J. Fox", "Christopher Lloyd"]),
    ("The Breakfast Club", 1985, "comedy drama", "teen-movie ensemble coming-of-age", ["Emilio Estevez", "Molly Ringwald", "Judd Nelson"]),
    ("The Goonies", 1985, "adventure family comedy", "kids-adventure treasure-hunt ensemble", ["Sean Astin", "Josh Brolin", "Corey Feldman"]),
    ("Aliens", 1986, "sci-fi action horror", "creature-feature military-sf franchise practical-effects", ["Sigourney Weaver", "Michael Biehn"]),
    ("Top Gun", 1986, "action drama", "military high-gloss blockbuster", ["Tom Cruise", "Kelly McGillis", "Val Kilmer"]),
    ("Ferris Bueller's Day Off", 1986, "comedy", "teen-movie fourth-wall", ["Matthew Broderick", "Alan Ruck", "Mia Sara"]),
    ("Stand by Me", 1986, "drama adventure", "coming-of-age kids-adventure", ["Wil Wheaton", "River Phoenix", "Corey Feldman"]),
    ("Predator", 1987, "sci-fi action", "creature-feature military one-man-army", ["Arnold Schwarzenegger", "Carl Weathers"]),
    ("RoboCop", 1987, "sci-fi action crime", "dystopian satire cyborg violent", ["Peter Weller", "Nancy Allen"]),
    ("Lethal Weapon", 1987, "action crime comedy", "buddy-cop action-comedy franchise", ["Mel Gibson", "Danny Glover"]),
    ("The Untouchables", 1987, "crime drama", "gangster-epic period-piece", ["Kevin Costner", "Sean Connery", "Robert De Niro"]),
    ("The Princess Bride", 1987, "fantasy adventure comedy romance", "fairy-tale storybook cult-classic", ["Cary Elwes", "Robin Wright"]),
    ("Dirty Dancing", 1987, "romance drama music", "dance coming-of-age", ["Patrick Swayze", "Jennifer Grey"]),
    ("Fatal Attraction", 1987, "thriller drama", "erotic-thriller", ["Michael Douglas", "Glenn Close"]),
    ("Die Hard", 1988, "action thriller", "one-man-army hostage franchise", ["Bruce Willis", "Alan Rickman"]),
    ("Who Framed Roger Rabbit", 1988, "comedy fantasy crime animation", "live-action-animation neo-noir period-piece", ["Bob Hoskins", "Christopher Lloyd"]),
    ("Big", 1988, "comedy fantasy family", "wish-fantasy", ["Tom Hanks", "Elizabeth Perkins"]),
    ("Coming to America", 1988, "comedy romance", "fish-out-of-water romcom", ["Eddie Murphy", "Arsenio Hall"]),
    ("Beetlejuice", 1988, "comedy fantasy horror", "supernatural-comedy gothic-whimsy practical-effects", ["Michael Keaton", "Geena Davis", "Alec Baldwin", "Winona Ryder"]),
    ("Rain Man", 1988, "drama", "road-movie prestige brothers", ["Dustin Hoffman", "Tom Cruise"]),
    ("Batman", 1989, "action crime fantasy", "superhero gothic-whimsy blockbuster", ["Michael Keaton", "Jack Nicholson", "Kim Basinger"]),
    ("Indiana Jones and the Last Crusade", 1989, "adventure action", "pulp-serial franchise", ["Harrison Ford", "Sean Connery"]),
    ("Back to the Future Part II", 1989, "sci-fi comedy adventure", "time-travel franchise", ["Michael J. Fox", "Christopher Lloyd"]),
    ("The Abyss", 1989, "sci-fi adventure thriller", "underwater cgi-milestone friendly-alien", ["Ed Harris", "Mary Elizabeth Mastrantonio", "Michael Biehn"]),
    ("Dead Poets Society", 1989, "drama", "coming-of-age mentor prestige", ["Robin Williams", "Ethan Hawke", "Robert Sean Leonard"]),
    ("When Harry Met Sally...", 1989, "romance comedy", "romcom talky", ["Billy Crystal", "Meg Ryan"]),
    ("Total Recall", 1990, "sci-fi action", "dystopian identity violent", ["Arnold Schwarzenegger", "Sharon Stone", "Rachel Ticotin"]),
    ("Home Alone", 1990, "comedy family", "slapstick christmas suburban", ["Macaulay Culkin", "Joe Pesci"]),
    ("Edward Scissorhands", 1990, "fantasy romance drama", "gothic-whimsy suburban fairy-tale", ["Johnny Depp", "Winona Ryder"]),
    ("Pretty Woman", 1990, "romance comedy", "romcom cinderella", ["Julia Roberts", "Richard Gere"]),
    ("Ghost", 1990, "romance fantasy thriller", "supernatural-romance tearjerker", ["Patrick Swayze", "Demi Moore", "Whoopi Goldberg"]),
    ("Goodfellas", 1990, "crime drama biography", "gangster-epic rise-and-fall violent", ["Ray Liotta", "Robert De Niro", "Joe Pesci"]),
    ("Terminator 2: Judgment Day", 1991, "sci-fi action", "killer-machine time-travel cgi-milestone franchise blockbuster", ["Arnold Schwarzenegger", "Linda Hamilton", "Edward Furlong"]),
    ("Point Break", 1991, "action crime", "heist undercover", ["Patrick Swayze", "Keanu Reeves"]),
    ("The Silence of the Lambs", 1991, "thriller crime horror", "serial-killer psychological-horror prestige", ["Jodie Foster", "Anthony Hopkins"]),
    ("Beauty and the Beast", 1991, "animation fantasy romance music family", "disney-renaissance fairy-tale animated-feature", ["Paige O'Hara", "Robby Benson"]),
    ("Reservoir Dogs", 1992, "crime thriller", "heist nonlinear pop-dialogue violent", ["Harvey Keitel", "Tim Roth", "Steve Buscemi"]),
    ("Basic Instinct", 1992, "thriller crime", "erotic-thriller neo-noir", ["Michael Douglas", "Sharon Stone"]),
    ("Unforgiven", 1992, "western drama", "revisionist-western prestige", ["Clint Eastwood", "Gene Hackman", "Morgan Freeman"]),
    ("Aladdin", 1992, "animation fantasy music family comedy", "disney-renaissance fairy-tale animated-feature", ["Robin Williams", "Scott Weinger"]),
    ("Jurassic Park", 1993, "sci-fi adventure thriller", "creature-feature cgi-milestone blockbuster", ["Sam Neill", "Laura Dern", "Jeff Goldblum"]),
    ("The Fugitive", 1993, "action thriller crime", "manhunt wrongly-accused", ["Harrison Ford", "Tommy Lee Jones"]),
    ("Groundhog Day", 1993, "comedy fantasy romance", "time-loop", ["Bill Murray", "Andie MacDowell"]),
    ("Sleepless in Seattle", 1993, "romance comedy", "romcom", ["Tom Hanks", "Meg Ryan"]),
    ("Schindler's List", 1993, "drama war history", "prestige period-epic", ["Liam Neeson", "Ben Kingsley", "Ralph Fiennes"]),
    ("Speed", 1994, "action thriller", "ticking-clock hostage", ["Keanu Reeves", "Sandra Bullock", "Dennis Hopper"]),
    ("True Lies", 1994, "action comedy thriller", "spy action-comedy blockbuster", ["Arnold Schwarzenegger", "Jamie Lee Curtis"]),
    ("Ace Ventura: Pet Detective", 1994, "comedy", "slapstick spoof", ["Jim Carrey", "Courteney Cox"]),
    ("The Mask", 1994, "comedy fantasy", "slapstick cartoon-effects", ["Jim Carrey", "Cameron Diaz"]),
    ("Forrest Gump", 1994, "drama romance comedy", "tearjerker prestige", ["Tom Hanks", "Robin Wright", "Gary Sinise"]),
    ("The Shawshank Redemption", 1994, "drama crime", "prison prestige", ["Tim Robbins", "Morgan Freeman"]),
    ("Pulp Fiction", 1994, "crime comedy thriller", "nonlinear pop-dialogue violent neo-noir ensemble", ["John Travolta", "Samuel L. Jackson", "Uma Thurman", "Bruce Willis", "Harvey Keitel", "Tim Roth"]),
    ("The Lion King", 1994, "animation drama music family", "disney-renaissance coming-of-age animated-feature", ["Matthew Broderick", "James Earl Jones", "Jeremy Irons"]),
    ("Twelve Monkeys", 1995, "sci-fi thriller", "time-travel dystopian", ["Bruce Willis", "Madeleine Stowe", "Brad Pitt"]),
    ("Toy Story", 1995, "animation comedy family adventure", "cgi-milestone buddy animated-feature", ["Tom Hanks", "Tim Allen"]),
    ("Braveheart", 1995, "war drama history", "period-epic prestige battle", ["Mel Gibson", "Sophie Marceau"]),
    ("Se7en", 1995, "crime thriller mystery", "serial-killer neo-noir twist-ending", ["Brad Pitt", "Morgan Freeman"]),
    ("The Usual Suspects", 1995, "crime thriller mystery", "twist-ending nonlinear neo-noir heist", ["Kevin Spacey", "Gabriel Byrne"]),
    ("Heat", 1995, "crime action drama", "heist crime-epic", ["Al Pacino", "Robert De Niro"]),
    ("Independence Day", 1996, "sci-fi action", "alien-invasion disaster blockbuster", ["Will Smith", "Bill Pullman", "Jeff Goldblum"]),
    ("Mission: Impossible", 1996, "action thriller", "spy franchise", ["Tom Cruise", "Jon Voight"]),
    ("Fargo", 1996, "crime comedy thriller", "dark-comedy quirky-crime", ["Frances McDormand", "William H. Macy", "Steve Buscemi"]),
    ("Scream", 1996, "horror mystery", "slasher meta-horror teen-movie", ["Neve Campbell", "Courteney Cox", "David Arquette"]),
    ("Men in Black", 1997, "sci-fi comedy action", "alien-invasion buddy-cop action-comedy", ["Tommy Lee Jones", "Will Smith"]),
    ("The Fifth Element", 1997, "sci-fi action", "space-opera stylized dystopian", ["Bruce Willis", "Milla Jovovich", "Gary Oldman"]),
    ("Air Force One", 1997, "action thriller", "hostage one-man-army", ["Harrison Ford", "Gary Oldman", "Glenn Close"]),
    ("Titanic", 1997, "romance drama history", "period-epic disaster blockbuster tearjerker", ["Leonardo DiCaprio", "Kate Winslet"]),
    ("Good Will Hunting", 1997, "drama", "mentor prestige", ["Matt Damon", "Robin Williams", "Ben Affleck"]),
    ("L.A. Confidential", 1997, "crime mystery thriller", "neo-noir period-piece", ["Kevin Spacey", "Russell Crowe", "Guy Pearce", "Kim Basinger"]),
    ("Armageddon", 1998, "sci-fi action", "disaster blockbuster", ["Bruce Willis", "Ben Affleck", "Liv Tyler"]),
    ("The Truman Show", 1998, "comedy drama sci-fi", "media-satire satire", ["Jim Carrey", "Laura Linney", "Ed Harris"]),
    ("The Big Lebowski", 1998, "comedy crime", "dark-comedy quirky-crime cult-classic", ["Jeff Bridges", "John Goodman", "Julianne Moore"]),
    ("There's Something About Mary", 1998, "comedy romance", "gross-out romcom", ["Cameron Diaz", "Ben Stiller", "Matt Dillon"]),
    ("Saving Private Ryan", 1998, "war drama", "prestige battle gritty", ["Tom Hanks", "Matt Damon"]),
    ("You've Got Mail", 1998, "romance comedy", "romcom", ["Tom Hanks", "Meg Ryan"]),
    ("The Matrix", 1999, "sci-fi action", "tech-noir dystopian stylized cgi-milestone", ["Keanu Reeves", "Laurence Fishburne", "Carrie-Anne Moss"]),
    ("American Beauty", 1999, "drama comedy", "suburban dark-comedy prestige", ["Kevin Spacey", "Annette Bening"]),
    ("Notting Hill", 1999, "romance comedy", "romcom", ["Julia Roberts", "Hugh Grant"]),
    ("The Green Mile", 1999, "drama fantasy crime", "prison tearjerker", ["Tom Hanks", "Michael Clarke Duncan"]),
    ("Fight Club", 1999, "drama thriller", "twist-ending dark-comedy satire", ["Brad Pitt", "Edward Norton", "Helena Bonham Carter"]),
    ("The Sixth Sense", 1999, "thriller horror drama", "twist-ending supernatural-horror slow-burn", ["Bruce Willis", "Haley Joel Osment", "Toni Collette"]),
]

# title -> (directors, settings, themes)
DETAILS = {
    "The Empire Strikes Back": (["Irvin Kershner"], "space", "father-son rebellion"),
    "Airplane!": (["Jim Abrahams", "David Zucker", "Jerry Zucker"], "aboard-a-plane", "disaster"),
    "Caddyshack": (["Harold Ramis"], "country-club", "class-clash"),
    "The Blues Brothers": (["John Landis"], "chicago", "music redemption"),
    "Raging Bull": (["Martin Scorsese"], "new-york", "boxing self-destruction"),
    "The Shining": (["Stanley Kubrick"], "isolated-outpost", "madness family"),
    "Raiders of the Lost Ark": (["Steven Spielberg"], "1930s desert", "treasure-hunt nazis"),
    "Blade Runner": (["Ridley Scott"], "los-angeles future", "artificial-humans identity"),
    "E.T. the Extra-Terrestrial": (["Steven Spielberg"], "suburbia", "aliens friendship family"),
    "Tron": (["Steven Lisberger"], "inside-a-computer", "virtual-reality ai"),
    "The Thing": (["John Carpenter"], "isolated-outpost", "aliens survival"),
    "Return of the Jedi": (["Richard Marquand"], "space", "father-son rebellion"),
    "Trading Places": (["John Landis"], "philadelphia christmas", "class-clash wall-street"),
    "Scarface": (["Brian De Palma"], "miami", "drug-trade gangsters"),
    "The Terminator": (["James Cameron"], "los-angeles", "ai survival"),
    "Ghostbusters": (["Ivan Reitman"], "new-york", "ghosts"),
    "Indiana Jones and the Temple of Doom": (["Steven Spielberg"], "1930s", "treasure-hunt"),
    "Gremlins": (["Joe Dante"], "small-town christmas", "monsters"),
    "A Nightmare on Elm Street": (["Wes Craven"], "suburbia", "dreams teen-terror"),
    "Back to the Future": (["Robert Zemeckis"], "small-town 1950s", "family inventor"),
    "The Breakfast Club": (["John Hughes"], "high-school chicago", "friendship identity"),
    "The Goonies": (["Richard Donner"], "small-town", "treasure-hunt friendship"),
    "Aliens": (["James Cameron"], "space", "aliens survival"),
    "Top Gun": (["Tony Scott"], "military-base", "rivalry pilots"),
    "Ferris Bueller's Day Off": (["John Hughes"], "high-school chicago", "friendship"),
    "Stand by Me": (["Rob Reiner"], "small-town 1950s", "friendship"),
    "Predator": (["John McTiernan"], "jungle", "aliens survival"),
    "RoboCop": (["Paul Verhoeven"], "detroit future", "corruption artificial-humans"),
    "Lethal Weapon": (["Richard Donner"], "los-angeles christmas", "partners grief"),
    "The Untouchables": (["Brian De Palma"], "chicago 1930s", "corruption gangsters"),
    "The Princess Bride": (["Rob Reiner"], "fairy-tale-kingdom", "true-love revenge"),
    "Dirty Dancing": (["Emile Ardolino"], "1960s", "dance class-clash first-love"),
    "Fatal Attraction": (["Adrian Lyne"], "new-york", "obsession affair"),
    "Die Hard": (["John McTiernan"], "los-angeles christmas", "terrorism"),
    "Who Framed Roger Rabbit": (["Robert Zemeckis"], "los-angeles 1940s", "conspiracy"),
    "Big": (["Penny Marshall"], "new-york", "wish childhood"),
    "Coming to America": (["John Landis"], "new-york", "royalty true-love"),
    "Beetlejuice": (["Tim Burton"], "small-town", "ghosts afterlife"),
    "Rain Man": (["Barry Levinson"], "las-vegas", "brothers family"),
    "Batman": (["Tim Burton"], "gotham", "vigilante"),
    "Indiana Jones and the Last Crusade": (["Steven Spielberg"], "1930s desert", "father-son treasure-hunt nazis"),
    "Back to the Future Part II": (["Robert Zemeckis"], "small-town future", "family inventor"),
    "The Abyss": (["James Cameron"], "under-the-sea", "aliens marriage"),
    "Dead Poets Society": (["Peter Weir"], "1950s boarding-school", "conformity"),
    "When Harry Met Sally...": (["Rob Reiner"], "new-york", "friends-to-lovers"),
    "Total Recall": (["Paul Verhoeven"], "mars future", "identity memory conspiracy"),
    "Home Alone": (["Chris Columbus"], "suburbia christmas", "family burglars"),
    "Edward Scissorhands": (["Tim Burton"], "suburbia", "outsider artificial-humans"),
    "Pretty Woman": (["Garry Marshall"], "los-angeles", "class-clash true-love"),
    "Ghost": (["Jerry Zucker"], "new-york", "afterlife ghosts true-love"),
    "Goodfellas": (["Martin Scorsese"], "new-york", "gangsters loyalty"),
    "Terminator 2: Judgment Day": (["James Cameron"], "los-angeles", "ai survival"),
    "Point Break": (["Kathryn Bigelow"], "los-angeles", "undercover surfing"),
    "The Silence of the Lambs": (["Jonathan Demme"], "fbi", "investigation"),
    "Beauty and the Beast": (["Gary Trousdale", "Kirk Wise"], "fairy-tale-kingdom", "true-love curse outsider"),
    "Reservoir Dogs": (["Quentin Tarantino"], "los-angeles", "betrayal"),
    "Basic Instinct": (["Paul Verhoeven"], "san-francisco", "obsession investigation"),
    "Unforgiven": (["Clint Eastwood"], "old-west", "revenge"),
    "Aladdin": (["Ron Clements", "John Musker"], "fairy-tale-kingdom", "royalty wish"),
    "Jurassic Park": (["Steven Spielberg"], "island", "monsters science-gone-wrong"),
    "The Fugitive": (["Andrew Davis"], "chicago", "wrongly-accused"),
    "Groundhog Day": (["Harold Ramis"], "small-town", "redemption"),
    "Sleepless in Seattle": (["Nora Ephron"], "seattle", "grief true-love"),
    "Schindler's List": (["Steven Spielberg"], "world-war-ii", "holocaust redemption"),
    "Speed": (["Jan de Bont"], "los-angeles", "terrorism"),
    "True Lies": (["James Cameron"], "", "spy marriage terrorism"),
    "Ace Ventura: Pet Detective": (["Tom Shadyac"], "miami", "animals investigation"),
    "The Mask": (["Chuck Russell"], "", "transformation gangsters"),
    "Forrest Gump": (["Robert Zemeckis"], "american-south", "friendship americana"),
    "The Shawshank Redemption": (["Frank Darabont"], "prison", "friendship redemption wrongly-accused"),
    "Pulp Fiction": (["Quentin Tarantino"], "los-angeles", "gangsters redemption"),
    "The Lion King": (["Roger Allers", "Rob Minkoff"], "african-savanna", "father-son royalty"),
    "Twelve Monkeys": (["Terry Gilliam"], "philadelphia future", "pandemic madness"),
    "Toy Story": (["John Lasseter"], "suburbia", "friendship rivalry toys"),
    "Braveheart": (["Mel Gibson"], "medieval", "rebellion revenge"),
    "Se7en": (["David Fincher"], "", "investigation partners"),
    "The Usual Suspects": (["Bryan Singer"], "los-angeles", "betrayal investigation gangsters"),
    "Heat": (["Michael Mann"], "los-angeles", "rivalry cops-and-robbers"),
    "Independence Day": (["Roland Emmerich"], "", "aliens"),
    "Mission: Impossible": (["Brian De Palma"], "europe", "spy betrayal"),
    "Fargo": (["Coen brothers"], "snowbound-midwest", "kidnapping investigation"),
    "Scream": (["Wes Craven"], "small-town high-school", "teen-terror"),
    "Men in Black": (["Barry Sonnenfeld"], "new-york", "aliens partners"),
    "The Fifth Element": (["Luc Besson"], "future space", "chosen-one aliens"),
    "Air Force One": (["Wolfgang Petersen"], "aboard-a-plane", "terrorism"),
    "Titanic": (["James Cameron"], "1910s at-sea", "class-clash true-love disaster"),
    "Good Will Hunting": (["Gus Van Sant"], "boston", "genius"),
    "L.A. Confidential": (["Curtis Hanson"], "los-angeles 1950s", "corruption investigation"),
    "Armageddon": (["Michael Bay"], "space", "disaster father-daughter"),
    "The Truman Show": (["Peter Weir"], "small-town", "media identity staged-reality"),
    "The Big Lebowski": (["Coen brothers"], "los-angeles", "kidnapping friendship"),
    "There's Something About Mary": (["Farrelly brothers"], "miami", "obsession true-love"),
    "Saving Private Ryan": (["Steven Spielberg"], "world-war-ii", "mission"),
    "You've Got Mail": (["Nora Ephron"], "new-york", "true-love rivalry"),
    "The Matrix": (["The Wachowskis"], "inside-a-computer", "chosen-one ai staged-reality"),
    "American Beauty": (["Sam Mendes"], "suburbia", "midlife-crisis"),
    "Notting Hill": (["Roger Michell"], "london", "celebrity true-love"),
    "The Green Mile": (["Frank Darabont"], "prison american-south 1930s", "wrongly-accused miracle"),
    "Fight Club": (["David Fincher"], "", "identity consumerism"),
    "The Sixth Sense": (["M. Night Shyamalan"], "philadelphia", "ghosts afterlife"),
}

# Readable link labels for setting and theme tags
SETTING_LABELS = {
    "los-angeles": "set in Los Angeles", "new-york": "set in New York", "chicago": "set in Chicago",
    "philadelphia": "set in Philadelphia", "miami": "set in Miami", "space": "set in space",
    "future": "set in the future", "small-town": "small-town setting", "suburbia": "suburban setting",
    "christmas": "set at Christmas", "1930s": "set in the 1930s", "1950s": "set in the 1950s",
    "world-war-ii": "World War II", "high-school": "high school", "inside-a-computer": "inside a computer",
    "isolated-outpost": "isolated outpost", "aboard-a-plane": "aboard a plane",
    "fairy-tale-kingdom": "fairy-tale kingdom", "american-south": "American South", "prison": "prison",
}
THEME_LABELS = {
    "ai": "rogue AI", "artificial-humans": "artificial humans", "father-son": "fathers and sons",
    "true-love": "true love", "class-clash": "class clash", "treasure-hunt": "treasure hunt",
    "staged-reality": "staged reality", "wrongly-accused": "wrongly accused",
    "teen-terror": "teens in terror", "chosen-one": "the chosen one",
}

# Readable link labels for style tags and genres (fallback: tag with dashes as spaces)
STYLE_LABELS = {
    "snl-comedy": "SNL-alumni comedy",
    "cgi-milestone": "CGI milestone",
    "tech-noir": "tech-noir future",
    "neo-noir": "neo-noir",
    "romcom": "romantic comedy",
    "pulp-serial": "pulp serial adventure",
    "military-sf": "military sci-fi",
    "disney-renaissance": "Disney Renaissance",
    "period-epic": "period epic",
    "gangster-epic": "gangster epic",
    "fourth-wall": "breaks the fourth wall",
    "one-man-army": "one-man army",
    "action-comedy": "action comedy",
    "kids-adventure": "kids on an adventure",
    "fish-out-of-water": "fish out of water",
    "practical-effects": "practical effects",
    "teen-movie": "teen movie",
    "twist-ending": "twist ending",
    "dark-comedy": "dark comedy",
    "quirky-crime": "quirky crime",
    "media-satire": "media satire",
    "alien-invasion": "alien invasion",
    "friendly-alien": "friendly alien",
    "killer-machine": "killer machine",
    "buddy-cop": "buddy cops",
    "space-opera": "space opera",
    "time-travel": "time travel",
    "gothic-whimsy": "gothic whimsy",
    "supernatural-comedy": "supernatural comedy",
    "supernatural-horror": "supernatural horror",
    "psychological-horror": "psychological horror",
    "serial-killer": "serial killer hunt",
    "creature-feature": "creature feature",
    "coming-of-age": "coming of age",
    "erotic-thriller": "erotic thriller",
    "disguise-comedy": "disguise comedy",
    "rise-and-fall": "rise and fall",
    "pop-dialogue": "pop-culture dialogue",
    "road-movie": "road movie",
    "cult-classic": "cult classic",
    "prestige": "prestige drama",
    "stylized": "stylized visuals",
    "animated-feature": "animated feature",
}
GENRE_LABELS = {"sci-fi": "sci-fi", "music": "musical"}

# Tags too broad to explain a link on their own
WEAK_LABEL_TAGS = {"blockbuster", "franchise", "prestige", "violent", "ensemble"}


def parse(movies):
    out = []
    for title, year, genres, styles, leads in movies:
        assert 1980 <= year <= 1999, title
        directors, settings, themes = DETAILS[title]
        out.append({
            "label": f"{title} ({year})",
            "year": year,
            "leads": list(leads),
            "directors": list(directors),
            "tags": {
                "genre": set(genres.split()),
                "style": set(styles.split()),
                "setting": set(settings.split()),
                "theme": set(themes.split()),
            },
        })
    assert len(DETAILS) == len(out), "every film needs exactly one DETAILS entry"
    return out


TAG_WEIGHTS = {"genre": W_GENRE, "style": W_STYLE, "setting": W_SETTING, "theme": W_THEME}
TAG_LABELS = {"style": STYLE_LABELS, "setting": SETTING_LABELS, "theme": THEME_LABELS}


def tag_rarity(films):
    """Inverse frequency per (family, tag): a tag shared by 2 films outweighs one shared by 15."""
    freq = Counter((fam, t) for f in films for fam, tags in f["tags"].items() for t in tags)
    n = len(films)
    return {k: math.log(1 + n / c) for k, c in freq.items()}


def tag_similarity(a, b, rarity):
    total = 0.0
    for fam, weight in TAG_WEIGHTS.items():
        ta, tb = a["tags"][fam], b["tags"][fam]
        union = ta | tb
        if union:
            total += weight * sum(rarity[(fam, t)] for t in ta & tb) / sum(rarity[(fam, t)] for t in union)
    return total


def link_label(a, b, shared_leads, shared_directors, rarity):
    """Explain a link: shared leads, else shared director, else the rarest shared tag, else genres."""
    if shared_leads:
        return ", ".join(shared_leads[:2])
    if shared_directors:
        return f"dir. {shared_directors[0]}"
    candidates = [
        (fam, t) for fam in ("setting", "theme", "style")
        for t in a["tags"][fam] & b["tags"][fam]
        if not (fam == "style" and t in WEAK_LABEL_TAGS)
    ]
    if candidates:
        fam, tag = max(candidates, key=lambda k: (rarity[k], k))
        return TAG_LABELS[fam].get(tag, tag.replace("-", " "))
    shared_genres = sorted(a["tags"]["genre"] & b["tags"]["genre"])
    return " & ".join(GENRE_LABELS.get(g, g) for g in shared_genres[:2])


def build_links(films):
    rarity = tag_rarity(films)
    pairs = {}
    for i, j in combinations(range(len(films)), 2):
        a, b = films[i], films[j]
        pairs[(i, j)] = (
            tag_similarity(a, b, rarity),
            [x for x in a["leads"] if x in b["leads"]],
            [x for x in a["directors"] if x in b["directors"]],
        )
    top_sim = max(sim for sim, _, _ in pairs.values())
    norm = {k: sim / top_sim for k, (sim, _, _) in pairs.items()}

    keep = {k for k, (_, leads, dirs) in pairs.items() if leads or dirs}
    tag_only = sorted((k for k, (_, leads, dirs) in pairs.items() if not leads and not dirs),
                      key=lambda k: -norm[k])
    keep.update(k for k in tag_only if norm[k] >= TAG_KEEP)
    degree = Counter(n for k in keep for n in k)
    for n in range(len(films)):
        for k in (k for k in tag_only if n in k and k not in keep):
            if degree[n] >= MIN_LINKS:
                break
            keep.add(k)
            degree.update(k)

    def tier(k):
        _, leads, dirs = pairs[k]
        return "lead" if leads else "director" if dirs else "tag"

    # Rank each tier's links by tag similarity and spread them evenly across its range
    ranges = {"lead": LEAD_RANGE, "director": DIRECTOR_RANGE, "tag": TAG_RANGE}
    scores = {}
    for name, (lo, hi) in ranges.items():
        members = sorted((k for k in keep if tier(k) == name), key=lambda k: norm[k])
        for rank, k in enumerate(members):
            frac = rank / (len(members) - 1) if len(members) > 1 else 1.0
            bonus = EXTRA_LEAD_BONUS * (len(pairs[k][1]) - 1) if name == "lead" else 0.0
            scores[k] = round(min(MAX_SCORE, lo + (hi - lo) * frac + bonus), 2)

    links = []
    for i, j in sorted(keep):
        _, leads, dirs = pairs[(i, j)]
        score = scores[(i, j)]
        a, b = films[i], films[j]
        label = link_label(a, b, leads, dirs, rarity)
        if abs(a["year"] - b["year"]) < MIN_INFLUENCE_GAP:
            links.append((a, b, score, label, False))
        else:
            older, newer = (a, b) if a["year"] < b["year"] else (b, a)
            links.append((older, newer, score, label, True))
    return links


def csv_cell(text):
    text = str(text)
    return f'"{text}"' if any(c in text for c in ',"\n') else text


def to_csv_rows(links):
    rows = ["From,To,Score,Label"]
    for src, dst, score, label, directed in links:
        rows.append(",".join([csv_cell(src["label"]), csv_cell(dst["label"]), f"{score:g}", csv_cell(label)]))
        if not directed:
            rows.append(",".join([csv_cell(dst["label"]), csv_cell(src["label"]), f"{score:g}", csv_cell(label)]))
    return rows


def to_js_block(rows):
    lines = [
        BEGIN,
        "// 100 films (1980-1999) linked by shared leads, directors, genre, style, setting, and theme.",
        "// Arrows run from an older film to a newer one it plausibly influenced; films",
        f"// released within {MIN_INFLUENCE_GAP - 1} year of each other get a non-directional link.",
        f'export const MOVIES_8090_NAME = "{DATASET_NAME}";',
        f'export const MOVIES_8090_SUBTITLE = "{DATASET_SUBTITLE}";',
        "export const MOVIES_8090_CSV = [",
    ]
    for r in rows:
        escaped = r.replace("\\", "\\\\").replace('"', '\\"')
        lines.append(f'  "{escaped}",')
    lines.append('].join("\\n") + "\\n";')
    lines.append(END)
    return "\n".join(lines)


def write_block(block):
    text = SAMPLE_DATA.read_text()
    pattern = re.compile(re.escape(BEGIN) + r".*?" + re.escape(END), re.S)
    if pattern.search(text):
        text = pattern.sub(lambda _: block, text)
    else:
        text = text.rstrip("\n") + "\n\n" + block + "\n"
    SAMPLE_DATA.write_text(text)


def print_stats(films, links):
    degree = Counter()
    for src, dst, *_ in links:
        degree[src["label"]] += 1
        degree[dst["label"]] += 1
    directed = sum(1 for l in links if l[4])
    labels = Counter(l[3] for l in links)
    print(f"films={len(films)} links={len(links)} directed={directed} non-directional={len(links) - directed}")
    print(f"degree min={min(degree.values())} max={max(degree.values())} isolated={len(films) - len(degree)}")
    hist = Counter(min(d, 12) for d in degree.values())
    print("degree histogram:", " ".join(f"{d}{'+' if d == 12 else ''}:{hist[d]}" for d in sorted(hist)))
    bands = Counter(min(9, int(l[2] * 10)) for l in links)
    print("score histogram:", " ".join(f"{b / 10:.1f}:{bands[b]}" for b in sorted(bands)))
    print("most-connected:", ", ".join(f"{k} ({v})" for k, v in degree.most_common(6)))
    print("top labels:", ", ".join(f"{k} ({v})" for k, v in labels.most_common(12)))


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--write", action="store_true", help="rewrite the generated block in src/sample-data.js")
    args = parser.parse_args()

    films = parse(MOVIES)
    labels = [f["label"] for f in films]
    assert len(set(labels)) == len(labels), "duplicate film labels"
    links = build_links(films)
    print_stats(films, links)
    if args.write:
        write_block(to_js_block(to_csv_rows(links)))
        print(f"Wrote {SAMPLE_DATA.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
